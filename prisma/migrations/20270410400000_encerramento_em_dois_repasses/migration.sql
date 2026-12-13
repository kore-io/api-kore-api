-- O encerramento em dois repasses, com partes da comissão ainda a receber (Conta RN15; decisões
-- 524(4) e 526(3)). O estado novo `waiting_installments` não é `paid` nem `empty`: o e-mail
-- guardado continua até o último repasse (`drop_settled_closing_email` não muda).

-- A parte que só espera a parcela do cartão. A de um pagamento de uma parcela, a retida e a
-- bloqueada não são: essas seguram também o primeiro repasse.
CREATE FUNCTION commission_awaits_installment(c commissions) RETURNS boolean
  LANGUAGE sql
  IMMUTABLE
  SET search_path = public, pg_temp
  AS $$ SELECT c.status = 'pending' AND c.installment_count > 1 AND c.received_at IS NULL $$;
ALTER FUNCTION commission_awaits_installment(commissions) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION commission_awaits_installment(commissions) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commission_awaits_installment(commissions) TO kore_backoffice;

-- Igual à de 20270408400000 fora do trecho das parcelas.
CREATE OR REPLACE FUNCTION referrer_closing_state(p_referrer uuid, p_now timestamptz)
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
    v_first boolean;
  BEGIN
    SELECT r.status, r.user_id, r.closing_held_since,
           COALESCE(r.deactivated_at, p_now) AS deactivated_at INTO v_ref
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
               WHERE c.referrer_id = p_referrer AND c.status IN ('pending', 'held', 'blocked')
                 AND NOT public.commission_awaits_installment(c)) THEN
      RETURN QUERY SELECT 'waiting_commissions'::text, NULL::text, v_balance, NULL::timestamptz;
      RETURN;
    END IF;
    -- Só faltam parcelas do cartão. O primeiro repasse leva o que já estava disponível quando a
    -- pessoa saiu; sem isso, ou depois dele, tudo espera a última parcela (524(4)). O saldo
    -- negativo também: as partes por vir o abatem. A comissão conta pelo dia de Brasília, como a
    -- liberação: a saída pode atrasar para depois dela no mesmo dia.
    IF EXISTS (SELECT 1 FROM public.commissions c
               WHERE c.referrer_id = p_referrer AND public.commission_awaits_installment(c)) THEN
      SELECT COALESCE((SELECT sum(c.amount_cents) FROM public.commissions c
                       WHERE c.referrer_id = p_referrer AND c.status = 'available'
                         AND c.payout_id IS NULL
                         AND (c.available_at AT TIME ZONE 'America/Sao_Paulo')::date
                             <= (v_ref.deactivated_at AT TIME ZONE 'America/Sao_Paulo')::date), 0)
           + COALESCE((SELECT sum(a.amount_cents) FROM public.commission_adjustments a
                       WHERE a.referrer_id = p_referrer AND a.payout_id IS NULL
                         AND a.created_at <= v_ref.deactivated_at), 0) > 0
         AND v_balance > 0
         AND NOT EXISTS (SELECT 1 FROM public.payouts p
                         WHERE p.referrer_id = p_referrer AND p.is_closing AND p.status = 'paid')
      INTO v_first;
      IF NOT v_first THEN
        RETURN QUERY SELECT 'waiting_installments'::text, NULL::text, v_balance, NULL::timestamptz;
        RETURN;
      END IF;
    END IF;
    -- O repasse aberto decide o saldo: recusado, as comissões voltam, e o desconto vale sobre
    -- elas (503). Só depois de fechar o negativo é baixado.
    IF v_balance < 0 AND v_open.status IS NOT NULL THEN
      RETURN QUERY SELECT 'checking'::text, 'open_payout'::text, v_balance, v_ref.closing_held_since;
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
