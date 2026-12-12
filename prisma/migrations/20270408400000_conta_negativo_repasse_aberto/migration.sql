-- O saldo negativo com um repasse comum aberto (Conta RN15; decisão 503): não é baixado, e o
-- encerramento fica em conferência (`checking`, `open_payout`). Antes a baixa saía na hora, e o
-- repasse recusado devolvia as comissões inteiras, sem o desconto. Igual à de 20270304100000
-- fora desse trecho.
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
