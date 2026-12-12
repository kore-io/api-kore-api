-- Fila do titular e execução pelo Admin (card 82, C5; Conta RN17, RN18 e RN19; decisões
-- 484(5) e 484(15)). Sem tabela nova: o pedido ganha a sucessora da assessoria, o prazo de
-- resposta passa a ser gravado, e as funções do C2 e do C3 são refeitas onde a revisão pediu.

ALTER TABLE "account_deletion_requests" ADD COLUMN "successor_user_id" UUID;
ALTER TABLE "account_deletion_requests"
  ADD CONSTRAINT "account_deletion_requests_successor_user_id_fkey"
  FOREIGN KEY ("successor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A sucessora vira dona da assessoria quando o acesso da dona sai (484(15)(B)).
GRANT UPDATE ("role") ON "organization_members" TO kore_rls;

-- Todo endereço de e-mail sai do texto, menos os do próprio Kore (o canal `privacidade@`).
CREATE FUNCTION scrub_email_addresses(p_text text) RETURNS text
  LANGUAGE sql
  IMMUTABLE
  AS $$
    SELECT regexp_replace(p_text,
      '[A-Za-z0-9._%+-]+@(?!kore\.com\.br(?![A-Za-z0-9-]|\.[A-Za-z0-9]))[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+', '[excluído]', 'gi')
  $$;

-- O pedido (Conta RN08, RN09, RN14, RN17 e RN18). Resultado: ok · scheduled (já há um pedido
-- aberto) · not_allowed (staff ou conta que não está ativa) · last_admin · invalid_successor ·
-- recent_access_change (um Cancelar de troca de e-mail ainda vale) · not_found.
-- A assinatura ganhou a sucessora da assessoria: a função antiga sai.
DROP FUNCTION request_account_deletion(uuid, uuid, account_deletion_origin, uuid, text, date,
                                       date, timestamptz);
CREATE FUNCTION request_account_deletion(p_id uuid, p_user uuid,
                                         p_origin account_deletion_origin, p_admin uuid,
                                         p_reason text, p_received_on date, p_ends_on date,
                                         p_now timestamptz, p_successor uuid DEFAULT NULL)
  RETURNS TABLE (result text, request_id uuid, access_ends_on date,
                 available_at timestamptz, wedding_ids uuid[], other_owners jsonb)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_scope uuid[];
    v_user record;
    v_open record;
    v_until timestamptz;
    v_marked uuid[];
    v_owners jsonb;
  BEGIN
    IF NOT public.lock_account_email(p_user) THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::date, NULL::timestamptz,
        NULL::uuid[], NULL::jsonb; RETURN;
    END IF;
    v_scope := public.account_deletion_scope(p_user);
    PERFORM 1 FROM public.referrers r WHERE r.user_id = p_user FOR UPDATE;
    SELECT u.status, u.platform_role INTO v_user
    FROM public.users u WHERE u.id = p_user FOR UPDATE;
    IF v_user.status IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::date, NULL::timestamptz,
        NULL::uuid[], NULL::jsonb; RETURN;
    END IF;
    -- Admin e suporte ficam fora (RN17); o último Admin tem recusa própria. O usuário bloqueado
    -- só é excluído pelo Admin, a pedido do titular por outro canal (RN18).
    IF v_user.platform_role = 'admin' AND p_origin = 'admin' AND v_user.status = 'active'
       AND (SELECT count(*) FROM public.users a
            WHERE a.platform_role = 'admin' AND a.status = 'active') <= 1 THEN
      RETURN QUERY SELECT 'last_admin'::text, NULL::uuid, NULL::date, NULL::timestamptz,
        NULL::uuid[], NULL::jsonb; RETURN;
    END IF;
    IF v_user.platform_role <> 'none' OR NOT (v_user.status = 'active'
       OR (v_user.status = 'blocked' AND p_origin = 'admin')) THEN
      RETURN QUERY SELECT 'not_allowed'::text, NULL::uuid, NULL::date, NULL::timestamptz,
        NULL::uuid[], NULL::jsonb; RETURN;
    END IF;
    SELECT r.id, r.access_ends_on INTO v_open FROM public.account_deletion_requests r
    WHERE r.user_id = p_user AND r.status IN ('scheduled', 'waiting_lock');
    IF v_open.id IS NOT NULL THEN
      RETURN QUERY SELECT 'scheduled'::text, v_open.id, v_open.access_ends_on,
        NULL::timestamptz, NULL::uuid[], NULL::jsonb; RETURN;
    END IF;
    v_until := public.email_change_cancel_until(p_user, p_now);
    IF v_until IS NOT NULL THEN
      RETURN QUERY SELECT 'recent_access_change'::text, NULL::uuid, NULL::date, v_until,
        NULL::uuid[], NULL::jsonb; RETURN;
    END IF;

    -- A sucessora da assessoria (484(15)(B)): um membro ativo de uma assessoria de que a
    -- pessoa é dona. Opcional; sem ela, a assessoria fica sem dona e o Admin indica.
    IF p_successor IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.organization_members o
         JOIN public.organization_members s ON s.organization_id = o.organization_id
         WHERE o.user_id = p_user AND o.role = 'owner' AND o.removed_at IS NULL
           AND s.user_id = p_successor AND s.role = 'member' AND s.removed_at IS NULL
           AND EXISTS (SELECT 1 FROM public.users su
                       WHERE su.id = p_successor AND su.status = 'active')) THEN
      RETURN QUERY SELECT 'invalid_successor'::text, NULL::uuid, NULL::date, NULL::timestamptz,
        NULL::uuid[], NULL::jsonb; RETURN;
    END IF;

    -- O prazo de resposta de 15 dias conta do dia em que o pedido chegou (484(5)): o que o
    -- Admin informou ou, sem isso, o dia do pedido em Brasília.
    INSERT INTO public.account_deletion_requests
      (id, created_at, user_id, origin, admin_user_id, reason, requested_at, received_at,
       access_ends_on, status, response_due_on, successor_user_id)
    VALUES (p_id, p_now, p_user, p_origin, p_admin, p_reason, p_now, p_received_on, p_ends_on,
            'scheduled',
            coalesce(p_received_on, (p_now AT TIME ZONE 'America/Sao_Paulo')::date) + 15,
            p_successor);

    SELECT coalesce(array_agg(w.id ORDER BY w.id), '{}') INTO v_marked
    FROM public.weddings w
    WHERE w.id = ANY (v_scope) AND w.deletion_scheduled_for IS NULL
      AND NOT public.account_deletion_has_staying_owner(w.id, p_user);
    UPDATE public.weddings
    SET deletion_scheduled_for = p_ends_on, deletion_requested_by_user_id = p_user,
        account_deletion_request_id = p_id, updated_at = now()
    WHERE id = ANY (v_marked);

    -- Os outros donos dos casamentos da pessoa: quem já tinha pedido é avisado de
    -- que o casamento agora sai junto (D9).
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'weddingId', m.wedding_id, 'userId', m.user_id,
             'marked', m.wedding_id = ANY (v_marked),
             'requested', EXISTS (SELECT 1 FROM public.account_deletion_requests r
                                  WHERE r.user_id = m.user_id
                                    AND r.status IN ('scheduled', 'waiting_lock')))
           ORDER BY m.wedding_id, m.user_id), '[]') INTO v_owners
    FROM public.memberships m
    WHERE m.wedding_id = ANY (v_scope) AND m.role = 'owner' AND m.removed_at IS NULL
      AND m.user_id <> p_user;
    RETURN QUERY SELECT 'ok'::text, p_id, p_ends_on, NULL::timestamptz, v_marked, v_owners;
  END
  $$;

-- O Cancelar da troca de e-mail: só desfaz a exclusão pedida depois da troca (D4), e trava
-- também os casamentos que o pedido marcou, na ordem única (Wedding antes de Referrer e User).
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

    -- O contato do casal volta só se ainda for o endereço novo.
    UPDATE public.weddings SET contact_email = v_change.old_email, updated_at = now()
    WHERE id = ANY (v_change.repointed_wedding_ids) AND contact_email = v_change.new_email;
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

-- A lápide, agora também sem os endereços que o Admin escreveu no motivo do pedido (RN18).
CREATE OR REPLACE FUNCTION tombstone_account(p_request uuid, p_now timestamptz) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_user uuid;
    v_emails text[];
    v_pattern text;
  BEGIN
    SELECT r.user_id INTO v_user FROM public.account_deletion_requests r
    WHERE r.id = p_request AND r.status = 'waiting_lock';
    IF v_user IS NULL THEN RETURN; END IF;
    -- Só os endereços que foram dela: o da conta e os das trocas que ela confirmou. O que a
    -- troca só pediu (a API responde 202 a qualquer endereço) nunca foi provado dela, e um
    -- endereço velho que hoje é o e-mail de outra conta é dessa conta.
    SELECT array_agg(DISTINCT lower(e)) INTO v_emails FROM (
      SELECT u.email::text AS e FROM public.users u WHERE u.id = v_user
      UNION ALL SELECT c.old_email::text FROM public.email_changes c WHERE c.user_id = v_user
      UNION ALL SELECT c.new_email::text FROM public.email_changes c WHERE c.user_id = v_user) x
    WHERE e IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.users o
                      WHERE o.id <> v_user AND lower(o.email::text) = lower(x.e))
      -- Um endereço que aparece na troca de e-mail de outra conta também foi dela.
      AND NOT EXISTS (SELECT 1 FROM public.email_changes o
                      WHERE o.user_id <> v_user
                        AND (lower(o.old_email::text) = lower(x.e)
                             OR lower(o.new_email::text) = lower(x.e)));
    -- Sem endereço só dela (todos são de outra conta), as varreduras por endereço não pegam
    -- nada; o apagamento por user_id e a lápide seguem sempre.
    v_emails := coalesce(v_emails, '{}');

    DELETE FROM public.login_challenges WHERE lower(email::text) = ANY (v_emails);
    DELETE FROM public.email_change_requests WHERE user_id = v_user;
    DELETE FROM public.email_changes WHERE user_id = v_user;
    -- O convite que ela recebeu e não aceitou perde o endereço (cai); o aceito só é dela
    -- quando foi ela quem aceitou: linha ligada a outra conta fica, seja qual for o endereço.
    DELETE FROM public.access_invitations
    WHERE lower(email::text) = ANY (v_emails) AND accepted_at IS NULL;
    UPDATE public.access_invitations SET email = NULL
    WHERE lower(email::text) = ANY (v_emails) AND accepted_at IS NOT NULL AND kind = 'couple'
      AND accepted_by_user_id = v_user;
    DELETE FROM public.access_invitations
    WHERE lower(email::text) = ANY (v_emails) AND accepted_at IS NOT NULL
      AND accepted_by_user_id = v_user;
    UPDATE public.access_invitations SET accepted_for_email = NULL
    WHERE lower(accepted_for_email::text) = ANY (v_emails) AND accepted_by_user_id = v_user;
    DELETE FROM public.event_staff_accesses
    WHERE user_id = v_user
       OR (user_id IS NULL AND lower(email::text) = ANY (v_emails));
    -- Só os casamentos dela (os marcados já foram expurgados; os de que saiu, a etapa 1 travou).
    UPDATE public.weddings SET contact_email = NULL, updated_at = now()
    WHERE lower(contact_email::text) = ANY (v_emails)
      AND id IN (SELECT m.wedding_id FROM public.memberships m WHERE m.user_id = v_user);

    -- O endereço inteiro, com borda: `ana.x@` não pode comer o `joana.x@` de outra pessoa.
    SELECT '(?<![A-Za-z0-9._%+-])(' || string_agg(
             regexp_replace(e, '([\\^$.|?*+()\[\]{}])', '\\\1', 'g'), '|') ||
           ')(?![A-Za-z0-9_%+-]|\.[A-Za-z0-9])'
    INTO v_pattern FROM unnest(v_emails) AS e;
    UPDATE public.application_logs
    SET data = regexp_replace(data::text, v_pattern, '[excluído]', 'gi')::jsonb
    WHERE data IS NOT NULL AND data::text ~* v_pattern;
    -- O nome da assessoria dela também sai do log da troca (484(14)); o log fica.
    UPDATE public.application_logs
    SET data = jsonb_set(jsonb_set(data, '{from}', '"[excluído]"'), '{to}', '"[excluído]"')
    WHERE action = 'planner.credit_name_changed' AND data ? 'from'
      AND entity_id = ANY (SELECT id::text FROM public.referrers WHERE user_id = v_user);
    UPDATE public.alerts
    SET data = regexp_replace(data::text, v_pattern, '[excluído]', 'gi')::jsonb
    WHERE data IS NOT NULL AND data::text ~* v_pattern;

    -- O nome da assessoria de que ela era a única dona sai também (484(14)); havendo outro
    -- membro ativo, o nome fica e o caso vai ao orquestrador.
    UPDATE public.organizations o SET name = '[excluído]'
    WHERE EXISTS (SELECT 1 FROM public.organization_members m
                  WHERE m.organization_id = o.id AND m.user_id = v_user AND m.role = 'owner')
      AND NOT EXISTS (SELECT 1 FROM public.organization_members m
                      WHERE m.organization_id = o.id AND m.removed_at IS NULL);
    UPDATE public.planners SET credit_name = NULL, phone = NULL, whatsapp = NULL,
      updated_at = now()
    WHERE referrer_id IN (SELECT id FROM public.referrers WHERE user_id = v_user);
    UPDATE public.users
    SET email = NULL, name = NULL, avatar_key = NULL, updated_at = now()
    WHERE id = v_user;
    -- O motivo do pedido do Admin registra o canal e o e-mail de quem escreveu (RN18), que pode
    -- não ser o da conta; nesse texto e no log do pedido, nenhum endereço fica, fora o do Kore.
    UPDATE public.application_logs
    SET data = jsonb_set(data, '{reason}', to_jsonb(public.scrub_email_addresses(data->>'reason')))
    WHERE entity_id = v_user::text
      AND action = 'user.deletion_requested' AND data ? 'reason'
      AND jsonb_typeof(data->'reason') = 'string';
    UPDATE public.account_deletion_requests
    SET status = 'completed', completed_at = p_now, hold_kind = NULL, hold_until = NULL,
        reason = public.scrub_email_addresses(reason)
    WHERE id = p_request;
  END
  $$;

-- A dona da assessoria saiu (484(15)(B)): quem ela indicou, se ainda é membro ativo, vira dona;
-- sem indicação ninguém é promovido, a assessoria fica sem dona e abre o Alert ao Admin. Roda
-- logo depois de a conta perder o acesso, com o mesmo `p_now` (a dona saiu com ele). A
-- assessoria sem outro membro ativo não entra: a lápide limpa o nome.
CREATE FUNCTION promote_organization_successor(p_request uuid, p_user uuid, p_now timestamptz)
  RETURNS TABLE (result text, organization_id uuid, successor_id uuid, member_ids uuid[])
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_org uuid;
    v_successor uuid;
    v_members uuid[];
  BEGIN
    SELECT r.successor_user_id INTO v_successor
    FROM public.account_deletion_requests r WHERE r.id = p_request;
    FOR v_org IN
      SELECT m.organization_id FROM public.organization_members m
      WHERE m.user_id = p_user AND m.role = 'owner' AND m.removed_at = p_now
      ORDER BY m.organization_id
    LOOP
      PERFORM 1 FROM public.organizations o WHERE o.id = v_org FOR UPDATE;
      IF EXISTS (SELECT 1 FROM public.organization_members m
                 WHERE m.organization_id = v_org AND m.role = 'owner'
                   AND m.removed_at IS NULL) THEN CONTINUE; END IF;
      SELECT coalesce(array_agg(m.user_id ORDER BY m.user_id), '{}') INTO v_members
      FROM public.organization_members m JOIN public.users u ON u.id = m.user_id
      WHERE m.organization_id = v_org AND m.role = 'member' AND m.removed_at IS NULL
        AND u.status = 'active';
      IF cardinality(v_members) = 0 THEN CONTINUE; END IF;
      IF v_successor IS NOT NULL AND v_successor = ANY (v_members) THEN
        UPDATE public.organization_members SET role = 'owner'
        WHERE organization_id = v_org AND user_id = v_successor AND role = 'member'
          AND removed_at IS NULL;
        RETURN QUERY SELECT 'promoted'::text, v_org, v_successor, v_members;
      ELSE
        INSERT INTO public.alerts (id, created_at, type, status, entity_type, entity_id, data)
        VALUES (public.log_uuid_v7(), p_now, 'organization_without_owner', 'open',
                'organization', v_org::text,
                jsonb_build_object('memberCount', cardinality(v_members)))
        ON CONFLICT DO NOTHING;
        RETURN QUERY SELECT 'ownerless'::text, v_org, NULL::uuid, v_members;
      END IF;
    END LOOP;
  END
  $$;

-- Quem pode ser indicada à frente da assessoria: os membros ativos das assessorias de que a
-- pessoa logada é dona. Para a prévia da exclusão (o kore_app não lê os vínculos dos outros).
CREATE FUNCTION account_deletion_successor_candidates()
  RETURNS TABLE (user_id uuid, name text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT s.user_id, u.name
    FROM public.organization_members o
    JOIN public.organization_members s ON s.organization_id = o.organization_id
    JOIN public.users u ON u.id = s.user_id
    WHERE o.user_id = public.current_user_id() AND o.role = 'owner' AND o.removed_at IS NULL
      AND s.role = 'member' AND s.removed_at IS NULL AND u.status = 'active'
    ORDER BY u.name, s.user_id
  $$;

-- O Admin indica a nova dona da assessoria sem dona (484(15)(B)). Resultado: ok · not_found ·
-- has_owner · not_member (a pessoa não é membro ativo, ou a conta já saiu).
CREATE FUNCTION assign_organization_owner(p_org uuid, p_user uuid) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM public.organizations o WHERE o.id = p_org FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF EXISTS (SELECT 1 FROM public.organization_members m
               WHERE m.organization_id = p_org AND m.role = 'owner'
                 AND m.removed_at IS NULL) THEN RETURN 'has_owner'; END IF;
    UPDATE public.organization_members m SET role = 'owner'
    WHERE m.organization_id = p_org AND m.user_id = p_user AND m.role = 'member'
      AND m.removed_at IS NULL
      AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = m.user_id AND u.status = 'active');
    IF NOT FOUND THEN RETURN 'not_member'; END IF;
    RETURN 'ok';
  END
  $$;

-- O pedido só conta como respondido com o e-mail "pedido recebido" aceito pelo servidor de
-- envio (RN19; 484(5); L2). Verdadeiro na primeira vez.
CREATE FUNCTION data_subject_request_answered(p_request uuid, p_now timestamptz) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    UPDATE public.account_deletion_requests SET answered_at = p_now
    WHERE id = p_request AND answered_at IS NULL;
    RETURN FOUND;
  END
  $$;

-- O Alert da véspera do prazo de 15 dias (RN19), uma vez por pedido: sem resposta, no dia
-- anterior ao `response_due_on` ou depois dele. O pedido cancelado não conta. Devolve quantos
-- abriu.
CREATE FUNCTION alert_data_subject_deadlines(p_now timestamptz) RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_opened integer;
  BEGIN
    WITH due AS (
      SELECT r.id, r.user_id, r.response_due_on
      FROM public.account_deletion_requests r
      WHERE r.answered_at IS NULL AND r.status <> 'canceled' AND r.response_due_on IS NOT NULL
        AND r.response_due_on - 1 <= (p_now AT TIME ZONE 'America/Sao_Paulo')::date
        AND NOT EXISTS (SELECT 1 FROM public.alerts a
                        WHERE a.type = 'data_subject_deadline'
                          AND a.entity_type = 'account_deletion_request'
                          AND a.entity_id = r.id::text)
      ORDER BY r.id
      FOR UPDATE OF r),
    opened AS (
      INSERT INTO public.alerts (id, created_at, type, status, entity_type, entity_id, data)
      SELECT public.log_uuid_v7(), p_now, 'data_subject_deadline', 'open',
             'account_deletion_request', due.id::text,
             jsonb_build_object('respondBy', due.response_due_on, 'userId', due.user_id)
      FROM due
      RETURNING 1)
    SELECT count(*)::integer INTO v_opened FROM opened;
    RETURN v_opened;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'request_account_deletion(uuid, uuid, account_deletion_origin, uuid, text, date, date, timestamptz, uuid)',
    'promote_organization_successor(uuid, uuid, timestamptz)',
    'account_deletion_successor_candidates()',
    'assign_organization_owner(uuid, uuid)',
    'data_subject_request_answered(uuid, timestamptz)',
    'alert_data_subject_deadlines(timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO kore_rls', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION
  request_account_deletion(uuid, uuid, account_deletion_origin, uuid, text, date, date,
                           timestamptz, uuid),
  promote_organization_successor(uuid, uuid, timestamptz),
  assign_organization_owner(uuid, uuid),
  data_subject_request_answered(uuid, timestamptz),
  alert_data_subject_deadlines(timestamptz)
  TO kore_backoffice;
GRANT EXECUTE ON FUNCTION account_deletion_successor_candidates() TO kore_app;
