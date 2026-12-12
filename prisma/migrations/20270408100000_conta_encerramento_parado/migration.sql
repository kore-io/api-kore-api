-- O Alert "Encerramento parado" (Conta RN15, L3; decisão 499(6)): resolvido pelo Admin, só
-- reabre numa espera nova; e a comissão bloqueada há mais de 30 dias também abre.

-- Desde quando a comissão está bloqueada. Nenhuma data dizia isso; o trigger cobre todos os
-- caminhos que bloqueiam (o Admin, o casamento, a autoindicação, a comissão que já nasce
-- bloqueada), e desbloquear a limpa.
ALTER TABLE "commissions" ADD COLUMN "blocked_at" TIMESTAMPTZ(3);
UPDATE "commissions" SET "blocked_at" = "updated_at" WHERE "status" = 'blocked';
CREATE FUNCTION commissions_blocked_at() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NEW.status <> 'blocked' THEN
      NEW.blocked_at := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.status <> 'blocked' THEN
      NEW.blocked_at := now();
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER trg_commissions_blocked_at
  BEFORE INSERT OR UPDATE OF status ON "commissions"
  FOR EACH ROW EXECUTE FUNCTION commissions_blocked_at();

-- Uma vez por espera: a espera é o `since`, que não muda enquanto ela dura. O índice único dos
-- abertos continua valendo para o que ainda não foi resolvido.
CREATE FUNCTION open_closing_stalled_alert(p_referrer uuid, p_since timestamptz,
                                           p_balance integer) RETURNS void
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    INSERT INTO public.alerts (id, type, status, entity_type, entity_id, data)
    SELECT public.log_uuid_v7(), 'closing_payout_stalled', 'open', 'referrer', p_referrer::text,
           jsonb_build_object('since', p_since, 'balanceCents', p_balance)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.alerts a
      WHERE a.type = 'closing_payout_stalled' AND a.entity_type = 'referrer'
        AND a.entity_id = p_referrer::text
        AND (a.data ->> 'since')::timestamptz = p_since)
    ON CONFLICT DO NOTHING
  $$;
ALTER FUNCTION open_closing_stalled_alert(uuid, timestamptz, integer) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION open_closing_stalled_alert(uuid, timestamptz, integer) FROM PUBLIC;

-- A rotina do encerramento: igual à de 20270408000000, com o Alert acima nos três lugares.
CREATE OR REPLACE FUNCTION close_referrer_balance(p_referrer uuid, p_payout uuid, p_idempotency_key uuid,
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
    v_blocked record;
  BEGIN
    PERFORM 1 FROM public.referrers r WHERE r.id = p_referrer AND r.status = 'inactive'
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_closing'::text, NULL::text, 0, NULL::uuid; RETURN;
    END IF;
    -- Nenhuma chave em carência é ativada aqui: a exclusão as desfez (471(5)).
    SELECT * INTO v_state FROM public.referrer_closing_state(p_referrer, p_now);
    PERFORM public.drop_settled_closing_email(p_referrer, p_now);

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
        PERFORM public.open_closing_stalled_alert(p_referrer, v_held, v_state.balance_cents);
      END IF;
      RETURN QUERY SELECT v_state.state, v_state.reason, v_state.balance_cents, NULL::uuid;
      RETURN;
    END IF;

    IF v_state.state = 'created' THEN
      -- O repasse aberto e parado há 30 dias (a espera do Admin para pagar).
      IF v_state.since IS NOT NULL AND v_state.since <= p_now - interval '30 days' THEN
        PERFORM public.open_closing_stalled_alert(p_referrer, v_state.since,
                                                  v_state.balance_cents);
      END IF;
      RETURN QUERY SELECT 'created_open'::text, NULL::text, v_state.balance_cents, NULL::uuid;
      RETURN;
    END IF;

    IF v_state.state = 'waiting_commissions' THEN
      -- A bloqueada só anda com o Admin: parada há 30 dias, também avisa (499(6)). O valor é o
      -- que está parado: as bloqueadas e o saldo que espera por elas.
      SELECT min(c.blocked_at) AS since, sum(c.amount_cents)::integer AS cents INTO v_blocked
      FROM public.commissions c
      WHERE c.referrer_id = p_referrer AND c.status = 'blocked';
      IF v_blocked.since <= p_now - interval '30 days' THEN
        PERFORM public.open_closing_stalled_alert(p_referrer, v_blocked.since,
                                                  v_state.balance_cents + v_blocked.cents);
      END IF;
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
