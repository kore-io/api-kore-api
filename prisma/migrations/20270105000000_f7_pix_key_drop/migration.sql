-- A pendência da chave Pix do casal que cai sozinha (card 78, PR 3c; Chave Pix
-- do casal RN11 e RN19; decisões 375, T5, e 379).

-- Cancela o pedido que ainda não vale, pelo sistema, com o motivo: trava o
-- Wedding, ativa a troca vencida (o que já vale não cai) e mata os links. Com
-- p_requester, só o pedido dessa pessoa. Devolve o pedido cancelado, ou nada.
CREATE FUNCTION drop_pix_key_pending(p_wedding uuid, p_reason pix_key_cancel_reason,
                                     p_requester uuid, p_now timestamptz, p_alert_id uuid)
  RETURNS TABLE (pix_key_id uuid, kind pix_key_kind, key_masked text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_key record;
  BEGIN
    PERFORM 1 FROM public.weddings WHERE id = p_wedding FOR UPDATE;
    PERFORM public.activate_due_pix_key(p_wedding, p_now, p_alert_id);
    -- O link de confirmar vencido não é pedido em andamento (RN06).
    SELECT k.id, k.kind, k.key_masked INTO v_key FROM public.pix_keys k
    WHERE k.wedding_id = p_wedding
      AND (k.status = 'pending_activation'
           OR (k.status = 'pending_confirmation' AND k.confirm_expires_at > p_now))
      AND (p_requester IS NULL OR k.requested_by_user_id = p_requester);
    IF v_key.id IS NULL THEN RETURN; END IF;
    UPDATE public.pix_keys
    SET status = 'canceled', canceled_at = p_now, cancel_reason = p_reason,
        canceled_by_user_id = NULL, confirm_token_hash = NULL, updated_at = now()
    WHERE id = v_key.id;
    UPDATE public.pix_key_cancel_tokens SET used_at = p_now
    WHERE wedding_id = p_wedding AND pix_key_id = v_key.id AND used_at IS NULL;
    RETURN QUERY SELECT v_key.id, v_key.kind, v_key.key_masked;
  END
  $$;

-- Quem sai do casamento deixa de ser dono: cai o pedido que a própria pessoa
-- fez. Roda na transação dela, ainda como pessoa dona.
CREATE FUNCTION drop_my_pix_key_pending(p_wedding uuid, p_now timestamptz, p_alert_id uuid)
  RETURNS TABLE (pix_key_id uuid, kind pix_key_kind, key_masked text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.owned_wedding_ids() o WHERE o = p_wedding) THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT d.pix_key_id, d.kind, d.key_masked
      FROM public.drop_pix_key_pending(p_wedding, 'requester_removed', public.current_user_id(),
                                       p_now, p_alert_id) d;
  END
  $$;

ALTER FUNCTION drop_pix_key_pending(uuid, pix_key_cancel_reason, uuid, timestamptz, uuid)
  OWNER TO kore_rls;
REVOKE ALL ON FUNCTION drop_pix_key_pending(uuid, pix_key_cancel_reason, uuid, timestamptz, uuid)
  FROM PUBLIC;
GRANT EXECUTE
  ON FUNCTION drop_pix_key_pending(uuid, pix_key_cancel_reason, uuid, timestamptz, uuid)
  TO kore_backoffice;
ALTER FUNCTION drop_my_pix_key_pending(uuid, timestamptz, uuid) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION drop_my_pix_key_pending(uuid, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION drop_my_pix_key_pending(uuid, timestamptz, uuid) TO kore_app;
