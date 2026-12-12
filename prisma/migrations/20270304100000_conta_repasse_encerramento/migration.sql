-- Repasse de encerramento (card 82, C4; Conta RN15 e RN16; decisões 471(5) e (9), 484(4),
-- 484(10) L1 e L3). O Referrer de quem saiu fica (comissões e prazo fiscal): depois dos 7
-- dias, a rotina cria um repasse único com o saldo guardado, sem o mínimo de R$ 50 e sem os
-- 30 dias, e o Admin o paga como os outros.
--
-- SEM VOLTA (M2). Para voltar atrás, para a frente:
--  * `chk_payouts_amount` só volta ao `>= 5000` depois de os repasses de encerramento
--    saírem da regra (por `is_closing`) ou serem excluídos;
--  * `uq_referrers_tax_id_hash` só volta a ser total se não houver par ativo/inativo com o
--    mesmo hash. Conferência (precisa devolver 0 linhas):
--      SELECT tax_id_hash FROM referrers WHERE tax_id_hash IS NOT NULL
--      GROUP BY tax_id_hash HAVING count(*) > 1;

-- O repasse de encerramento -----------------------------------------------------------
ALTER TABLE "payouts" ADD COLUMN "is_closing" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "payouts" DROP CONSTRAINT "chk_payouts_amount";
ALTER TABLE "payouts" ADD CONSTRAINT "chk_payouts_amount"
  CHECK ("amount_cents" >= 5000 OR ("is_closing" AND "amount_cents" > 0));

-- O e-mail de quem saiu (cifrado, só para o aviso do repasse) e o início da espera ------
ALTER TABLE "referrers" ADD COLUMN "closing_email_encrypted" TEXT;
ALTER TABLE "referrers" ADD COLUMN "closing_held_since" TIMESTAMPTZ(3);
ALTER TABLE "referrers" ADD CONSTRAINT "chk_referrers_closing_email"
  CHECK ("closing_email_encrypted" IS NULL OR "status" = 'inactive');
GRANT UPDATE ("closing_held_since", "updated_at") ON "referrers" TO kore_rls;
GRANT INSERT ON "commission_adjustments" TO kore_rls;

-- RN16: o documento é único só entre os não inativos --------------------------------
DROP INDEX "uq_referrers_tax_id_hash";
CREATE UNIQUE INDEX "uq_referrers_tax_id_hash" ON "referrers" ("tax_id_hash")
  WHERE "status" <> 'inactive';

-- O CPF ou CNPJ, uma vez só, único entre os não inativos; o mesmo documento de quem saiu
-- entra sem erro, sem herdar nada, e abre o Alert "possível retorno" (RN16), sem o documento.
-- Resultado: ok · locked · in_use · no_referrer.
CREATE OR REPLACE FUNCTION set_referrer_tax_id(p_type tax_id_type, p_encrypted text, p_hash text,
                                               p_version smallint)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_referrer uuid := public.current_referrer_id();
    v_current text;
    v_user uuid;
    v_previous record;
  BEGIN
    IF v_referrer IS NULL THEN RETURN 'no_referrer'; END IF;
    SELECT tax_id_hash, user_id INTO v_current, v_user FROM public.referrers
    WHERE id = v_referrer FOR UPDATE;
    IF v_current IS NOT NULL THEN RETURN 'locked'; END IF;
    IF EXISTS (SELECT 1 FROM public.referrers
               WHERE tax_id_hash = p_hash AND status <> 'inactive') THEN
      RETURN 'in_use';
    END IF;
    BEGIN
      UPDATE public.referrers
      SET tax_id_type = p_type, tax_id_encrypted = p_encrypted, tax_id_hash = p_hash,
          tax_id_hash_version = p_version, updated_at = now()
      WHERE id = v_referrer;
    EXCEPTION WHEN unique_violation THEN
      RETURN 'in_use';
    END;
    -- Quem saiu com este documento: só o Admin é avisado, com o id da conta anterior.
    SELECT r.id, r.user_id INTO v_previous FROM public.referrers r
    WHERE r.tax_id_hash = p_hash AND r.status = 'inactive' AND r.id <> v_referrer
    ORDER BY r.deactivated_at DESC NULLS LAST, r.id DESC LIMIT 1;
    IF v_previous.id IS NOT NULL THEN
      INSERT INTO public.alerts (id, type, status, entity_type, entity_id, data)
      VALUES (public.log_uuid_v7(), 'referrer_possible_return', 'open', 'referrer',
              v_referrer::text,
              jsonb_build_object('previousReferrerId', v_previous.id,
                                 'previousUserId', v_previous.user_id))
      ON CONFLICT DO NOTHING;
    END IF;
    WITH blocked AS (
      UPDATE public.commissions c
      SET status = 'blocked', block_reason = 'self_referral', updated_at = now()
      FROM public.payments p
      WHERE p.id = c.payment_id AND c.referrer_id = v_referrer
        AND c.status IN ('pending', 'available') AND p.payer_tax_id_hash = p_hash
      RETURNING c.payout_id)
    UPDATE public.payouts
    SET status = 'held', hold_reason = 'commission_blocked', updated_at = now()
    WHERE id IN (SELECT payout_id FROM blocked WHERE payout_id IS NOT NULL)
      AND status = 'requested';
    RETURN 'ok';
  END
  $$;

-- O estado do encerramento de um indicador que saiu (RN15): a única fonte, lida pela rotina
-- (que cria o repasse) e pelo Admin (que só vê). Sem trava: quem muda chama com o Referrer
-- travado. Estados:
--   not_closing · waiting_commissions (comissão pendente, retida ou bloqueada) · created
--   (repasse de encerramento aberto) · negative (saldo negativo, a baixar) · empty · paid ·
--   checking (open_payout: outro repasse aberto; recent_pix_key: chave pedida na janela de uma
--   troca de e-mail, ou trocada nas 48 h antes do pedido) · no_pix_key · ready.
-- `since`: desde quando espera o Admin (conferência e chave) ou o repasse aberto.
CREATE FUNCTION referrer_closing_state(p_referrer uuid, p_now timestamptz)
  RETURNS TABLE (state text, reason text, balance_cents integer, since timestamptz)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_ref record;
    v_open record;
    v_balance integer;
    v_key record;
    v_changed timestamptz;
    v_requested timestamptz;
  BEGIN
    SELECT r.status, r.user_id, r.closing_held_since INTO v_ref
    FROM public.referrers r WHERE r.id = p_referrer;
    IF v_ref.status IS DISTINCT FROM 'inactive' THEN
      RETURN QUERY SELECT 'not_closing'::text, NULL::text, 0, NULL::timestamptz; RETURN;
    END IF;

    SELECT COALESCE((SELECT sum(c.amount_cents) FROM public.commissions c
                     WHERE c.referrer_id = p_referrer AND c.status = 'available'
                       AND c.payout_id IS NULL), 0)
         + COALESCE((SELECT sum(a.amount_cents) FROM public.commission_adjustments a
                     WHERE a.referrer_id = p_referrer AND a.payout_id IS NULL), 0)
    INTO v_balance;

    SELECT p.is_closing, p.amount_cents, p.requested_at, p.status INTO v_open
    FROM public.payouts p
    WHERE p.referrer_id = p_referrer AND p.status IN ('requested', 'held', 'processing');
    IF v_open.is_closing THEN
      RETURN QUERY SELECT 'created'::text, NULL::text, v_open.amount_cents,
        CASE WHEN v_open.status = 'processing' THEN NULL ELSE v_open.requested_at END;
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM public.commissions c
               WHERE c.referrer_id = p_referrer AND c.status IN ('pending', 'held', 'blocked')) THEN
      RETURN QUERY SELECT 'waiting_commissions'::text, NULL::text, v_balance, NULL::timestamptz;
      RETURN;
    END IF;
    IF v_balance < 0 THEN
      RETURN QUERY SELECT 'negative'::text, NULL::text, v_balance, NULL::timestamptz; RETURN;
    END IF;
    IF v_balance = 0 THEN
      RETURN QUERY SELECT CASE WHEN EXISTS (
                                  SELECT 1 FROM public.payouts p
                                  WHERE p.referrer_id = p_referrer AND p.is_closing
                                    AND p.status = 'paid')
                               THEN 'paid' ELSE 'empty' END,
        NULL::text, 0, NULL::timestamptz;
      RETURN;
    END IF;
    IF v_open.status IS NOT NULL THEN
      RETURN QUERY SELECT 'checking'::text, 'open_payout'::text, v_balance, v_ref.closing_held_since;
      RETURN;
    END IF;

    SELECT k.id, k.created_at, k.activation_cause INTO v_key
    FROM public.referrer_pix_keys k
    WHERE k.referrer_id = p_referrer AND k.status = 'active';
    IF v_key.id IS NULL THEN
      RETURN QUERY SELECT 'no_pix_key'::text, NULL::text, v_balance, v_ref.closing_held_since;
      RETURN;
    END IF;
    -- O repasse recusado com esta chave não se repete sozinho: o Admin confere e cadastra a
    -- chave certa (a nova tem outro id e destrava).
    IF EXISTS (SELECT 1 FROM public.payouts p
               WHERE p.referrer_id = p_referrer AND p.is_closing AND p.status = 'rejected'
                 AND p.pix_key_id = v_key.id) THEN
      RETURN QUERY SELECT 'checking'::text, 'rejected_payout'::text, v_balance,
        v_ref.closing_held_since;
      RETURN;
    END IF;
    -- 484(4) e L1: a chave pedida nos 7 dias depois de uma troca de e-mail não paga sozinha;
    -- 471(5) S4: nem a trocada nas 48 h antes do pedido de exclusão.
    SELECT u.access_email_changed_at INTO v_changed FROM public.users u WHERE u.id = v_ref.user_id;
    SELECT max(q.requested_at) INTO v_requested FROM public.account_deletion_requests q
    WHERE q.user_id = v_ref.user_id AND q.status IN ('scheduled', 'waiting_lock', 'completed');
    IF v_key.activation_cause = 'email_change'
       OR (v_changed IS NOT NULL AND v_key.created_at >= v_changed
           AND v_key.created_at < v_changed + interval '7 days')
       OR (v_requested IS NOT NULL AND v_key.created_at <= v_requested
           AND v_key.created_at > v_requested - interval '48 hours') THEN
      RETURN QUERY SELECT 'checking'::text, 'recent_pix_key'::text, v_balance,
        v_ref.closing_held_since;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'ready'::text, NULL::text, v_balance, NULL::timestamptz;
  END
  $$;

-- A rotina do encerramento de um indicador (RN15), com o Referrer travado (G2):
--   created (o repasse, com o saldo inteiro) · written_off (o saldo negativo baixado, com
--   Alert) · checking · no_pix_key (esperam o Admin; o Alert de conferência abre uma vez, na
--   primeira espera) · waiting_commissions · created_open (já havia o repasse) · empty · paid ·
--   not_closing. O Alert `closing_payout_stalled` abre quando a espera passa de 30 dias (L3).
CREATE FUNCTION close_referrer_balance(p_referrer uuid, p_payout uuid, p_idempotency_key uuid,
                                       p_external_ref text, p_now timestamptz)
  RETURNS TABLE (result text, reason text, balance_cents integer, payout_id uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_state record;
    v_key record;
    v_taken integer;
    v_held timestamptz;
  BEGIN
    PERFORM 1 FROM public.referrers r WHERE r.id = p_referrer AND r.status = 'inactive'
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_closing'::text, NULL::text, 0, NULL::uuid; RETURN;
    END IF;
    -- Nenhuma chave em carência é ativada aqui: a exclusão as desfez (471(5)).
    SELECT * INTO v_state FROM public.referrer_closing_state(p_referrer, p_now);
    -- Sem saldo a receber (nem a receber depois da baixa), o e-mail do encerramento não tem
    -- mais para quê: sai (484(4)); o repasse pago também o apaga, pelo ledger.
    IF v_state.state IN ('empty', 'paid', 'negative') THEN
      UPDATE public.referrers SET closing_email_encrypted = NULL, updated_at = now()
      WHERE id = p_referrer AND closing_email_encrypted IS NOT NULL;
    END IF;

    IF v_state.state = 'negative' THEN
      -- Quem saiu não deve dinheiro ao Kore por aqui: a baixa zera o saldo, com Alert (RN15).
      INSERT INTO public.commission_adjustments (id, created_at, referrer_id, amount_cents,
                                                 reason, note)
      VALUES (public.log_uuid_v7(), p_now, p_referrer, -v_state.balance_cents, 'manual',
              'closing_write_off');
      INSERT INTO public.alerts (id, type, status, entity_type, entity_id, data)
      VALUES (public.log_uuid_v7(), 'closing_adjustment_written_off', 'open', 'referrer',
              p_referrer::text, jsonb_build_object('amountCents', -v_state.balance_cents))
      ON CONFLICT DO NOTHING;
      UPDATE public.referrers SET closing_held_since = NULL, updated_at = now()
      WHERE id = p_referrer AND closing_held_since IS NOT NULL;
      RETURN QUERY SELECT 'written_off'::text, NULL::text, -v_state.balance_cents, NULL::uuid;
      RETURN;
    END IF;

    IF v_state.state = 'checking' OR v_state.state = 'no_pix_key' THEN
      SELECT r.closing_held_since INTO v_held FROM public.referrers r WHERE r.id = p_referrer;
      IF v_held IS NULL THEN
        v_held := p_now;
        UPDATE public.referrers SET closing_held_since = p_now, updated_at = now()
        WHERE id = p_referrer;
        IF v_state.state = 'checking' THEN
          INSERT INTO public.alerts (id, type, status, entity_type, entity_id, data)
          VALUES (public.log_uuid_v7(), 'closing_payout_check', 'open', 'referrer',
                  p_referrer::text,
                  jsonb_build_object('reason', v_state.reason,
                                     'balanceCents', v_state.balance_cents))
          ON CONFLICT DO NOTHING;
        END IF;
      END IF;
      IF v_held <= p_now - interval '30 days' THEN
        INSERT INTO public.alerts (id, type, status, entity_type, entity_id, data)
        VALUES (public.log_uuid_v7(), 'closing_payout_stalled', 'open', 'referrer',
                p_referrer::text,
                jsonb_build_object('since', v_held, 'balanceCents', v_state.balance_cents))
        ON CONFLICT DO NOTHING;
      END IF;
      RETURN QUERY SELECT v_state.state, v_state.reason, v_state.balance_cents, NULL::uuid;
      RETURN;
    END IF;

    IF v_state.state = 'created' THEN
      -- O repasse aberto e parado há 30 dias (a espera do Admin para pagar).
      IF v_state.since IS NOT NULL AND v_state.since <= p_now - interval '30 days' THEN
        INSERT INTO public.alerts (id, type, status, entity_type, entity_id, data)
        VALUES (public.log_uuid_v7(), 'closing_payout_stalled', 'open', 'referrer',
                p_referrer::text,
                jsonb_build_object('since', v_state.since, 'balanceCents', v_state.balance_cents))
        ON CONFLICT DO NOTHING;
      END IF;
      RETURN QUERY SELECT 'created_open'::text, NULL::text, v_state.balance_cents, NULL::uuid;
      RETURN;
    END IF;

    IF v_state.state <> 'ready' THEN
      UPDATE public.referrers SET closing_held_since = NULL, updated_at = now()
      WHERE id = p_referrer AND closing_held_since IS NOT NULL;
      RETURN QUERY SELECT v_state.state, v_state.reason, v_state.balance_cents, NULL::uuid;
      RETURN;
    END IF;

    SELECT k.id, k.key_masked INTO v_key FROM public.referrer_pix_keys k
    WHERE k.referrer_id = p_referrer AND k.status = 'active';
    -- A rotina não passa pelo mínimo nem pelos 30 dias do pedido comum (A7).
    INSERT INTO public.payouts (id, created_at, updated_at, referrer_id, amount_cents, status,
                                pix_key_id, pix_key_masked, external_ref, idempotency_key,
                                requested_at, is_closing)
    VALUES (p_payout, p_now, now(), p_referrer, v_state.balance_cents, 'requested', v_key.id,
            v_key.key_masked, p_external_ref, p_idempotency_key, p_now, true);
    WITH taken AS (
      UPDATE public.commissions c SET payout_id = p_payout, updated_at = now()
      WHERE c.referrer_id = p_referrer AND c.status = 'available' AND c.payout_id IS NULL
      RETURNING c.amount_cents),
    adjusted AS (
      UPDATE public.commission_adjustments a SET payout_id = p_payout
      WHERE a.referrer_id = p_referrer AND a.payout_id IS NULL
      RETURNING a.amount_cents)
    SELECT COALESCE((SELECT sum(amount_cents) FROM taken), 0)
         + COALESCE((SELECT sum(amount_cents) FROM adjusted), 0)
    INTO v_taken;
    IF v_taken <> v_state.balance_cents THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'closing_amount_changed';
    END IF;
    UPDATE public.referrers SET closing_held_since = NULL, updated_at = now()
    WHERE id = p_referrer AND closing_held_since IS NOT NULL;
    RETURN QUERY SELECT 'created'::text, NULL::text, v_taken, p_payout;
  END
  $$;

-- O e-mail de quem saiu, guardado cifrado só quando ainda há o que pagar ou avisar (RN15):
-- comissão sem repasse pago, ajuste solto ou repasse aberto. Sem nada disso, o e-mail não
-- fica em lugar nenhum.
CREATE FUNCTION keep_closing_email(p_user uuid, p_encrypted text) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_referrer uuid;
  BEGIN
    SELECT r.id INTO v_referrer FROM public.referrers r
    WHERE r.user_id = p_user AND r.status = 'inactive' FOR UPDATE;
    IF v_referrer IS NULL THEN RETURN false; END IF;
    IF NOT (EXISTS (SELECT 1 FROM public.commissions c
                    WHERE c.referrer_id = v_referrer AND c.status <> 'paid'
                      AND c.status <> 'reversed')
            OR EXISTS (SELECT 1 FROM public.commission_adjustments a
                       WHERE a.referrer_id = v_referrer AND a.payout_id IS NULL)
            OR EXISTS (SELECT 1 FROM public.payouts p
                       WHERE p.referrer_id = v_referrer
                         AND p.status IN ('requested', 'held', 'processing'))) THEN
      RETURN false;
    END IF;
    UPDATE public.referrers SET closing_email_encrypted = p_encrypted, updated_at = now()
    WHERE id = v_referrer;
    RETURN true;
  END
  $$;
-- 471(5): a exclusão desfaz a troca de chave Pix que ainda não valia (em confirmação ou em
-- carência), e vale a chave anterior. No pedido e, para a chave pedida nos 7 dias, na hora de
-- remover o acesso; nenhuma das duas chega à rotina que ativa chaves vencidas.
CREATE FUNCTION cancel_pix_keys_on_account_deletion() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_key record;
  BEGIN
    FOR v_key IN
      UPDATE public.referrer_pix_keys k
      SET status = 'canceled', canceled_at = clock_timestamp(), confirm_token_hash = NULL,
          updated_at = now()
      FROM public.referrers r
      WHERE r.id = k.referrer_id AND r.user_id = NEW.user_id
        AND k.status IN ('pending_confirmation', 'pending_activation')
      RETURNING k.id, k.referrer_id, k.key_masked
    LOOP
      INSERT INTO public.application_logs
        (id, created_at, actor_kind, action, entity_type, entity_id, data)
      VALUES (public.log_uuid_v7(), clock_timestamp(), 'system',
              'referrer.pix_key_canceled_by_deletion', 'referrer', v_key.referrer_id::text,
              jsonb_build_object('pixKeyId', v_key.id, 'keyMasked', v_key.key_masked,
                                 'requestId', NEW.id));
    END LOOP;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION cancel_pix_keys_on_account_deletion() OWNER TO kore_rls;
REVOKE ALL ON FUNCTION cancel_pix_keys_on_account_deletion() FROM PUBLIC;
GRANT UPDATE ("status", "canceled_at", "confirm_token_hash", "updated_at")
  ON "referrer_pix_keys" TO kore_rls;
GRANT INSERT ON "application_logs" TO kore_rls;
CREATE TRIGGER trg_account_deletion_cancel_pix_keys
  AFTER INSERT ON "account_deletion_requests"
  FOR EACH ROW WHEN (NEW.status = 'scheduled')
  EXECUTE FUNCTION cancel_pix_keys_on_account_deletion();
CREATE TRIGGER trg_account_deletion_access_removed_cancel_pix_keys
  AFTER UPDATE OF "access_removed_at" ON "account_deletion_requests"
  FOR EACH ROW WHEN (OLD.access_removed_at IS NULL AND NEW.access_removed_at IS NOT NULL)
  EXECUTE FUNCTION cancel_pix_keys_on_account_deletion();

GRANT UPDATE ("closing_email_encrypted") ON "referrers" TO kore_rls;
GRANT SELECT ON "commission_adjustments", "commissions", "payouts", "referrer_pix_keys",
  "account_deletion_requests" TO kore_rls;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'referrer_closing_state(uuid, timestamptz)',
    'close_referrer_balance(uuid, uuid, uuid, text, timestamptz)',
    'keep_closing_email(uuid, text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO kore_rls', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION
  referrer_closing_state(uuid, timestamptz),
  close_referrer_balance(uuid, uuid, uuid, text, timestamptz),
  keep_closing_email(uuid, text)
  TO kore_backoffice;
