-- Cancelar o pedido da chave Pix do casal (card 78, PR 3b-b; Chave Pix do casal
-- RN10 e RN13; decisões 360, 375, D7, 379, 380 e 383(1)).

-- Pelo app, por qualquer pessoa dona, enquanto o pedido não vale. A troca
-- cancelada por quem não a pediu abre o alerta. Resultado: ok · not_owner ·
-- blocked · deletion_scheduled · not_found.
CREATE FUNCTION cancel_wedding_pix_key(p_wedding uuid, p_pix_key uuid, p_now timestamptz,
                                       p_alert_id uuid)
  RETURNS TABLE (result text, kind pix_key_kind, key_masked text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid := public.current_user_id();
    v_wedding record;
    v_key record;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.owned_wedding_ids() o WHERE o = p_wedding) THEN
      RETURN QUERY SELECT 'not_owner'::text, NULL::pix_key_kind, NULL::text; RETURN;
    END IF;
    SELECT w.blocked_at, w.deletion_scheduled_for INTO v_wedding
    FROM public.weddings w WHERE w.id = p_wedding FOR UPDATE;
    IF v_wedding.blocked_at IS NOT NULL OR v_wedding.deletion_scheduled_for IS NOT NULL THEN
      RETURN QUERY SELECT
        CASE WHEN v_wedding.blocked_at IS NOT NULL THEN 'blocked' ELSE 'deletion_scheduled' END,
        NULL::pix_key_kind, NULL::text; RETURN;
    END IF;
    -- O cancelar não alcança a troca que já vale (RN07).
    PERFORM public.activate_due_pix_key(p_wedding, p_now, p_alert_id);
    SELECT k.id, k.kind, k.key_masked, k.requested_by_user_id INTO v_key FROM public.pix_keys k
    WHERE k.wedding_id = p_wedding AND k.id = p_pix_key
      AND (k.status = 'pending_activation'
           OR (k.status = 'pending_confirmation' AND k.confirm_expires_at > p_now));
    IF v_key.id IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::pix_key_kind, NULL::text; RETURN;
    END IF;
    UPDATE public.pix_keys
    SET status = 'canceled', canceled_at = p_now, cancel_reason = 'user',
        canceled_by_user_id = v_user, confirm_token_hash = NULL, updated_at = now()
    WHERE id = v_key.id;
    UPDATE public.pix_key_cancel_tokens SET used_at = p_now
    WHERE wedding_id = p_wedding AND pix_key_id = v_key.id AND used_at IS NULL;
    IF v_key.kind = 'change' AND v_key.requested_by_user_id IS DISTINCT FROM v_user THEN
      INSERT INTO public.alerts (id, created_at, type, status, wedding_id, entity_type,
                                 entity_id, data)
      VALUES (p_alert_id, p_now, 'pix_key_change_canceled', 'open', p_wedding, 'wedding',
              p_wedding::text, jsonb_build_object('via', 'app', 'kind', v_key.kind))
      ON CONFLICT DO NOTHING;
    END IF;
    RETURN QUERY SELECT 'ok'::text, v_key.kind, v_key.key_masked;
  END
  $$;

-- Pelo link do e-mail, sem login: o token de uma pessoa que ainda é dona cancela
-- o pedido que não vale, e todos os links dele morrem. Todo cancelamento pelo
-- link abre o alerta, com o tipo do pedido. Resultado: ok · invalid, sem dado do
-- casamento.
CREATE FUNCTION cancel_pix_key_by_token(p_token_hash text, p_now timestamptz, p_alert_id uuid)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_wedding uuid;
    v_key record;
  BEGIN
    SELECT t.wedding_id INTO v_wedding FROM public.pix_key_cancel_tokens t
    WHERE t.token_hash = p_token_hash AND t.used_at IS NULL;
    IF v_wedding IS NULL THEN RETURN 'invalid'; END IF;
    PERFORM 1 FROM public.weddings WHERE id = v_wedding FOR UPDATE;
    -- Antes de tudo, a ativação vencida: o link não cancela uma chave que já vale.
    PERFORM public.activate_due_pix_key(v_wedding, p_now, p_alert_id);
    -- Relido sob o lock: outro link pode ter chegado antes.
    SELECT k.id, k.kind, t.user_id INTO v_key
    FROM public.pix_key_cancel_tokens t
    JOIN public.pix_keys k ON k.id = t.pix_key_id AND k.wedding_id = t.wedding_id
    JOIN public.memberships m ON m.wedding_id = t.wedding_id AND m.user_id = t.user_id
      AND m.role = 'owner' AND m.removed_at IS NULL
    WHERE t.token_hash = p_token_hash AND t.used_at IS NULL
      AND (k.status = 'pending_activation'
           OR (k.status = 'pending_confirmation' AND k.confirm_expires_at > p_now));
    IF v_key.id IS NULL THEN RETURN 'invalid'; END IF;
    UPDATE public.pix_keys
    SET status = 'canceled', canceled_at = p_now, cancel_reason = 'link',
        canceled_by_user_id = v_key.user_id, confirm_token_hash = NULL, updated_at = now()
    WHERE id = v_key.id;
    UPDATE public.pix_key_cancel_tokens SET used_at = p_now
    WHERE wedding_id = v_wedding AND pix_key_id = v_key.id AND used_at IS NULL;
    INSERT INTO public.alerts (id, created_at, type, status, wedding_id, entity_type, entity_id,
                               data)
    VALUES (p_alert_id, p_now, 'pix_key_change_canceled', 'open', v_wedding, 'wedding',
            v_wedding::text, jsonb_build_object('via', 'link', 'kind', v_key.kind))
    ON CONFLICT DO NOTHING;
    RETURN 'ok';
  END
  $$;

ALTER FUNCTION cancel_wedding_pix_key(uuid, uuid, timestamptz, uuid) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION cancel_wedding_pix_key(uuid, uuid, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cancel_wedding_pix_key(uuid, uuid, timestamptz, uuid) TO kore_app;
-- A rota pública não tem pessoa: roda pela conexão do backoffice.
ALTER FUNCTION cancel_pix_key_by_token(text, timestamptz, uuid) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION cancel_pix_key_by_token(text, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cancel_pix_key_by_token(text, timestamptz, uuid) TO kore_backoffice;
