-- O Cancelar da troca do e-mail e o contato do casamento (Conta RN03 e RN12; decisão 500(1)):
-- o site não pode mostrar um endereço que a pessoa disse não ser dela. Antes voltavam só os
-- contatos que a própria troca reapontou; o recebido depois, de quem excluiu a conta (496(2)),
-- ficava no endereço cancelado. Igual à de 20270306000000 fora do trecho do contato.
CREATE OR REPLACE FUNCTION cancel_email_change(p_token_hash text, p_now timestamptz, p_alert_id uuid)
  RETURNS TABLE (result text, user_id uuid, old_email text, wedding_keys jsonb,
                 referrer_key_canceled boolean, payout_held_id uuid,
                 deletion_canceled boolean)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_change record;
    v_referrer uuid;
    v_current public.citext;
    v_keys jsonb := '[]';
    v_key record;
    v_referrer_key boolean := false;
    v_payout uuid;
    v_invitation record;
    v_wedding uuid;
    v_result text;
    v_deletion uuid[];
  BEGIN
    SELECT c.* INTO v_change FROM public.email_changes c
    WHERE c.cancel_token_hash = p_token_hash;
    IF v_change.id IS NULL THEN
      RETURN QUERY SELECT 'expired'::text, NULL::uuid, NULL::text, NULL::jsonb, false,
        NULL::uuid, false; RETURN;
    END IF;
    PERFORM public.lock_login_email(v_change.old_email);
    -- A ordem única: Wedding, Referrer, Payout; depois a conta.
    PERFORM 1 FROM public.weddings w
    WHERE w.id = ANY (v_change.repointed_wedding_ids)
       OR w.id IN (SELECT m.wedding_id FROM public.memberships m
                   WHERE m.user_id = v_change.user_id AND m.removed_at IS NULL)
       OR w.id IN (SELECT k.wedding_id FROM public.pix_keys k
                   WHERE k.requested_by_user_id = v_change.user_id
                     AND k.status IN ('pending_confirmation', 'pending_activation'))
       -- Os casamentos que o pedido de exclusão marcou (os sem dono que a cerimonialista criou
       -- não têm vínculo dela): a função que desfaz o pedido os escreve, então entram na ordem.
       OR w.account_deletion_request_id IN (
            SELECT r.id FROM public.account_deletion_requests r
            WHERE r.user_id = v_change.user_id)
    ORDER BY w.id FOR UPDATE;
    SELECT r.id INTO v_referrer FROM public.referrers r
    WHERE r.user_id = v_change.user_id FOR UPDATE;
    SELECT u.email INTO v_current FROM public.users u
    WHERE u.id = v_change.user_id FOR UPDATE;
    -- Relido sob a trava: outro uso do link pode ter chegado antes.
    SELECT c.canceled_at, c.cancel_expires_at INTO v_change.canceled_at,
      v_change.cancel_expires_at
    FROM public.email_changes c WHERE c.id = v_change.id FOR UPDATE;

    v_result := CASE
      WHEN v_change.canceled_at IS NOT NULL THEN 'used'
      WHEN v_change.cancel_expires_at <= p_now THEN 'expired'
      WHEN EXISTS (SELECT 1 FROM public.users u
                   WHERE u.email = v_change.old_email AND u.id <> v_change.user_id)
        THEN 'unavailable'
      ELSE 'ok' END;
    IF v_result = 'unavailable' THEN
      INSERT INTO public.alerts (id, created_at, type, status, entity_type, entity_id, data)
      VALUES (p_alert_id, p_now, 'email_change_cancel_blocked', 'open', 'user',
              v_change.user_id::text, jsonb_build_object('changedAt', v_change.changed_at))
      ON CONFLICT DO NOTHING;
    END IF;
    IF v_result <> 'ok' THEN
      RETURN QUERY SELECT v_result, v_change.user_id, NULL::text, NULL::jsonb, false,
        NULL::uuid, false; RETURN;
    END IF;

    UPDATE public.users SET email = v_change.old_email, updated_at = now()
    WHERE id = v_change.user_id;
    UPDATE public.sessions SET revoked_at = p_now
    WHERE user_id = v_change.user_id AND revoked_at IS NULL;
    DELETE FROM public.auth_identities WHERE user_id = v_change.user_id;
    UPDATE public.email_change_requests SET invalidated_at = p_now
    WHERE user_id = v_change.user_id AND consumed_at IS NULL AND invalidated_at IS NULL;

    -- As chaves pedidas depois da troca que ainda não valem (484(2)).
    FOR v_key IN
      UPDATE public.pix_keys
      SET status = 'canceled', canceled_at = p_now, cancel_reason = 'access_email_changed',
          canceled_by_user_id = NULL, confirm_token_hash = NULL, updated_at = now()
      WHERE requested_by_user_id = v_change.user_id AND created_at >= v_change.changed_at
        AND status IN ('pending_confirmation', 'pending_activation')
      RETURNING id, wedding_id, kind, key_masked
    LOOP
      UPDATE public.pix_key_cancel_tokens SET used_at = p_now
      WHERE wedding_id = v_key.wedding_id AND pix_key_id = v_key.id AND used_at IS NULL;
      v_keys := v_keys || jsonb_build_object(
        'weddingId', v_key.wedding_id, 'pixKeyId', v_key.id, 'kind', v_key.kind,
        'keyMasked', v_key.key_masked);
    END LOOP;
    IF v_referrer IS NOT NULL THEN
      UPDATE public.referrer_pix_keys
      SET status = 'canceled', canceled_at = p_now, confirm_token_hash = NULL,
          updated_at = now()
      WHERE referrer_id = v_referrer AND created_at >= v_change.changed_at
        AND status IN ('pending_confirmation', 'pending_activation');
      v_referrer_key := FOUND;
    END IF;
    -- O repasse pedido junto da chave desfeita fica retido até o Admin olhar.
    IF v_referrer_key THEN
      UPDATE public.payouts
      SET status = 'held', hold_reason = 'pix_key_change', manual_hold = true,
          updated_at = now()
      WHERE referrer_id = v_referrer
        AND (status = 'requested' OR (status = 'held' AND hold_reason = 'pix_key_change'))
      RETURNING id INTO v_payout;
    END IF;

    -- O contato que está no endereço cancelado volta, por qualquer caminho que tenha chegado lá:
    -- nos casamentos que a troca reapontou e nos de que ela é dona (500(1)). Cancelado é o
    -- endereço da troca e, se o Admin trocou de novo depois, também o que a conta deixa agora.
    -- O que hoje é o login de outra pessoa dona daquele casamento é dela, e fica.
    FOR v_wedding IN
      UPDATE public.weddings w SET contact_email = v_change.old_email, updated_at = now()
      WHERE w.contact_email IN (v_change.new_email, v_current)
        AND w.contact_email <> v_change.old_email
        AND (w.id = ANY (v_change.repointed_wedding_ids)
             OR EXISTS (SELECT 1 FROM public.memberships m
                        WHERE m.wedding_id = w.id AND m.user_id = v_change.user_id
                          AND m.role = 'owner' AND m.removed_at IS NULL))
        AND NOT EXISTS (SELECT 1 FROM public.memberships o
                        JOIN public.users u ON u.id = o.user_id
                        WHERE o.wedding_id = w.id AND o.user_id <> v_change.user_id
                          AND o.role = 'owner' AND o.removed_at IS NULL
                          AND u.email = w.contact_email)
      RETURNING w.id
    LOOP
      INSERT INTO public.application_logs
        (id, created_at, wedding_id, actor_kind, actor_user_id, action, entity_type, entity_id,
         data)
      VALUES (public.log_uuid_v7(), p_now, v_wedding, 'user', v_change.user_id,
              'wedding.contact_repointed', 'wedding', v_wedding::text,
              jsonb_build_object('toUserId', v_change.user_id));
    END LOOP;
    -- O convite reapontado volta; se o antigo já tem outro pendente, cai.
    FOR v_invitation IN
      SELECT i.id, i.wedding_id FROM public.access_invitations i
      WHERE i.id = ANY (v_change.repointed_invitation_ids) AND i.email = v_change.new_email
        AND i.accepted_at IS NULL AND i.declined_at IS NULL AND i.revoked_at IS NULL
        AND i.superseded_at IS NULL
      FOR UPDATE
    LOOP
      IF EXISTS (SELECT 1 FROM public.access_invitations o
                 WHERE o.wedding_id = v_invitation.wedding_id AND o.email = v_change.old_email
                   AND o.accepted_at IS NULL AND o.declined_at IS NULL AND o.revoked_at IS NULL
                   AND o.superseded_at IS NULL) THEN
        UPDATE public.access_invitations SET revoked_at = p_now, token_encrypted = NULL
        WHERE id = v_invitation.id;
      ELSE
        UPDATE public.access_invitations SET email = v_change.old_email
        WHERE id = v_invitation.id;
      END IF;
    END LOOP;

    -- D4 (defesa extra): uma exclusão pedida depois da troca cai junto. Os casamentos
    -- já estão travados acima, e o pedido é travado pela função.
    -- Só a exclusão pedida depois da troca (D4): a de antes não é do Cancelar.
    IF EXISTS (SELECT 1 FROM public.account_deletion_requests r
               WHERE r.user_id = v_change.user_id AND r.status = 'scheduled'
                 AND r.requested_at >= v_change.changed_at) THEN
      v_deletion := public.cancel_open_account_deletion(v_change.user_id, p_now);
    END IF;

    -- Os links de exportação ainda abertos caem com o Cancelar (Conta RN21): a conta voltou ao
    -- e-mail de antes, e o link que saiu para o endereço novo não vale mais.
    UPDATE public.data_export_requests SET invalidated_at = p_now
    WHERE user_id = v_change.user_id AND invalidated_at IS NULL;

    UPDATE public.email_changes SET canceled_at = p_now WHERE id = v_change.id;
    INSERT INTO public.alerts (id, created_at, type, status, entity_type, entity_id, data)
    VALUES (p_alert_id, p_now, 'email_change_canceled', 'open', 'user', v_change.user_id::text,
            jsonb_build_object(
              'changedAt', v_change.changed_at,
              'pixKeysCanceled',
                jsonb_array_length(v_keys) + CASE WHEN v_referrer_key THEN 1 ELSE 0 END,
              'deletionCanceled', v_deletion IS NOT NULL,
              'payoutHeldId', v_payout,
              'adminChangeReverted', v_current <> v_change.new_email))
    ON CONFLICT (type, entity_type, entity_id) WHERE status = 'open'
    DO UPDATE SET data = EXCLUDED.data;
    RETURN QUERY SELECT 'ok'::text, v_change.user_id, v_change.old_email::text, v_keys,
      v_referrer_key, v_payout, v_deletion IS NOT NULL;
  END
  $$;
