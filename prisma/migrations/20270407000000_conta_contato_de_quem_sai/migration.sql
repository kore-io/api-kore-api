-- O contato do casamento quando alguém exclui a conta (Conta RN12; decisões 484(14) e 496(2)).
-- Vale para qualquer pessoa que sai, não só para quem é dona: havendo dono ativo, o contato
-- nunca fica nulo. A regra sai de dentro da saída do acesso e vira uma função só, chamada nas
-- duas etapas da exclusão; as duas travas passam a alcançar todos os casamentos da pessoa.

-- Em cada casamento de que a pessoa participou (também os de que já tinha saído) e cujo contato
-- é um endereço dela, o contato passa ao e-mail de login do dono ativo que entrou primeiro
-- (`repointed`); sem dono, fica nulo (`cleared`). Dela são o e-mail da conta e os das trocas
-- que confirmou, menos o que hoje é o login de outra conta: esse é da outra conta (RN11), e um
-- dono ativo que já o usa não muda. Quem chama já travou os casamentos; repetir não tem efeito.
-- `left_owner`: ela era do casal (escolhe o texto do e-mail). `money_pending`: abre o Alert.
CREATE FUNCTION move_departed_contacts(p_user uuid)
  RETURNS TABLE (wedding_id uuid, result text, left_owner boolean, to_user_id uuid,
                 to_email text, to_name text, money_pending boolean)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_emails text[];
    v_wedding uuid;
    v_owner record;
  BEGIN
    SELECT coalesce(array_agg(DISTINCT lower(x.e)), '{}') INTO v_emails FROM (
      SELECT u.email::text AS e FROM public.users u WHERE u.id = p_user
      UNION ALL SELECT c.old_email::text FROM public.email_changes c WHERE c.user_id = p_user
      UNION ALL SELECT c.new_email::text FROM public.email_changes c WHERE c.user_id = p_user) x
    WHERE x.e IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.users o
                      WHERE o.id <> p_user AND o.status <> 'deleted'
                        AND lower(o.email::text) = lower(x.e));

    FOR v_wedding IN
      SELECT w.id FROM public.weddings w
      WHERE w.status <> 'purged' AND lower(w.contact_email::text) = ANY (v_emails)
        AND w.id IN (SELECT m.wedding_id FROM public.memberships m WHERE m.user_id = p_user)
      ORDER BY w.id
    LOOP
      SELECT u.id, u.email, u.name INTO v_owner
      FROM public.memberships o JOIN public.users u ON u.id = o.user_id
      WHERE o.wedding_id = v_wedding AND o.role = 'owner' AND o.removed_at IS NULL
        AND o.user_id <> p_user AND u.status <> 'deleted' AND u.email IS NOT NULL
      ORDER BY o.created_at, o.id LIMIT 1;
      UPDATE public.weddings SET contact_email = v_owner.email, updated_at = now()
      WHERE id = v_wedding;
      RETURN QUERY SELECT v_wedding,
        CASE WHEN v_owner.id IS NULL THEN 'cleared' ELSE 'repointed' END,
        EXISTS (SELECT 1 FROM public.memberships m
                WHERE m.wedding_id = v_wedding AND m.user_id = p_user AND m.role = 'owner'),
        v_owner.id, v_owner.email::text, v_owner.name,
        EXISTS (SELECT 1 FROM public.payments p
                WHERE p.wedding_id = v_wedding
                  AND p.status IN ('pending', 'refund_requested', 'disputed'));
    END LOOP;
  END
  $$;
ALTER FUNCTION move_departed_contacts(uuid) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION move_departed_contacts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION move_departed_contacts(uuid) TO kore_backoffice;

-- Etapa 1, a saída do acesso: igual à de 20270303100000, sem o contato (agora na função acima)
-- e com a trava também nos casamentos de que ela já tinha saído.
CREATE OR REPLACE FUNCTION remove_account_access(p_request uuid, p_now timestamptz, p_today date)
  RETURNS TABLE (result text, user_id uuid, email text, name text, left_weddings jsonb,
                 dropped_keys jsonb, revoked_staff jsonb)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid;
    v_email public.citext;
    v_name text;
    v_req record;
    v_membership record;
    v_key record;
    v_left jsonb := '[]';
    v_keys jsonb := '[]';
    v_staff jsonb := '[]';
  BEGIN
    SELECT r.user_id INTO v_user FROM public.account_deletion_requests r WHERE r.id = p_request;
    IF v_user IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb,
        NULL::jsonb, NULL::jsonb; RETURN;
    END IF;
    PERFORM public.lock_account_email(v_user);
    -- Também os casamentos de que ela já tinha saído: o contato deles pode ser dela.
    PERFORM 1 FROM public.weddings w
    WHERE w.id IN (SELECT m.wedding_id FROM public.memberships m WHERE m.user_id = v_user)
       OR w.account_deletion_request_id = p_request
    ORDER BY w.id FOR UPDATE;
    PERFORM 1 FROM public.referrers r WHERE r.user_id = v_user FOR UPDATE;
    SELECT u.email, u.name INTO v_email, v_name FROM public.users u
    WHERE u.id = v_user FOR UPDATE;
    SELECT r.status, r.access_ends_on INTO v_req FROM public.account_deletion_requests r
    WHERE r.id = p_request FOR UPDATE;
    IF v_req.status <> 'scheduled' OR v_req.access_ends_on > p_today THEN
      RETURN QUERY SELECT 'not_due'::text, v_user, v_email::text, v_name, NULL::jsonb,
        NULL::jsonb, NULL::jsonb; RETURN;
    END IF;

    -- Reconferido sob a trava (RN13): o casamento em que ela ficou como última dona (o outro
    -- dono saiu nos 7 dias) sai junto, como o que o pedido marcou, e segue para as travas.
    UPDATE public.weddings w
    SET deletion_scheduled_for = p_today, deletion_requested_by_user_id = v_user,
        account_deletion_request_id = p_request, updated_at = now()
    WHERE w.status <> 'purged' AND w.account_deletion_request_id IS NULL
      AND w.deletion_scheduled_for IS NULL
      AND w.id IN (SELECT m.wedding_id FROM public.memberships m
                   WHERE m.user_id = v_user AND m.role = 'owner' AND m.removed_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM public.memberships o
                      JOIN public.users ou ON ou.id = o.user_id
                      WHERE o.wedding_id = w.id AND o.role = 'owner' AND o.removed_at IS NULL
                        AND o.user_id <> v_user AND ou.status <> 'deleted');

    -- Cada vínculo sai pelo caminho de sair do casamento (471(3)): o vínculo, o
    -- pedido de chave Pix que ela fez, o login do noivo e a equipe que convidou.
    FOR v_membership IN
      SELECT m.id, m.wedding_id, m.role FROM public.memberships m
      WHERE m.user_id = v_user AND m.removed_at IS NULL ORDER BY m.wedding_id, m.id
    LOOP
      IF v_membership.role = 'owner' THEN
        FOR v_key IN
          SELECT d.pix_key_id, d.kind, d.key_masked
          FROM public.drop_pix_key_pending(v_membership.wedding_id, 'requester_removed', v_user,
                                           p_now, public.log_uuid_v7()) d
        LOOP
          v_keys := v_keys || jsonb_build_object(
            'weddingId', v_membership.wedding_id, 'pixKeyId', v_key.pix_key_id,
            'kind', v_key.kind, 'keyMasked', v_key.key_masked);
        END LOOP;
      END IF;
      UPDATE public.memberships SET removed_at = p_now, removed_by_user_id = v_user
      WHERE id = v_membership.id;
      IF v_membership.role = 'owner' THEN
        UPDATE public.partners SET user_id = NULL
        WHERE wedding_id = v_membership.wedding_id AND user_id = v_user;
      ELSE
        -- A equipe do evento que a colaboradora convidou cai com ela (RN10 da Equipe).
        WITH revoked AS (
          UPDATE public.event_staff_accesses
          SET revoked_at = p_now, revoked_reason = 'collaborator_left', updated_at = p_now
          WHERE wedding_id = v_membership.wedding_id AND granted_by_user_id = v_user
            AND revoked_at IS NULL
          RETURNING id)
        SELECT coalesce(v_staff, '[]') || coalesce(
          jsonb_agg(jsonb_build_object('weddingId', v_membership.wedding_id, 'id', revoked.id,
                                       'reason', 'collaborator_left')), '[]')
        INTO v_staff FROM revoked;
      END IF;
      v_left := v_left || jsonb_build_object(
        'weddingId', v_membership.wedding_id, 'membershipId', v_membership.id,
        'role', v_membership.role);
    END LOOP;

    -- O vínculo com a assessoria encerra com o acesso (a lápide limpa o nome depois).
    UPDATE public.organization_members SET removed_at = p_now
    WHERE user_id = v_user AND removed_at IS NULL;

    -- Os acessos de equipe do evento dela encerram; a chegada que ela marcou fica
    -- (RN13 da Equipe).
    WITH revoked AS (
      UPDATE public.event_staff_accesses
      SET revoked_at = p_now, revoked_reason = 'account_deleted', updated_at = p_now
      WHERE revoked_at IS NULL AND (user_id = v_user OR email = v_email)
      RETURNING id, wedding_id)
    SELECT coalesce(v_staff, '[]') || coalesce(
      jsonb_agg(jsonb_build_object('weddingId', revoked.wedding_id, 'id', revoked.id,
                                   'reason', 'account_deleted')), '[]')
    INTO v_staff FROM revoked;

    UPDATE public.referrers SET status = 'inactive', deactivated_at = p_now, updated_at = now()
    WHERE user_id = v_user AND status <> 'inactive';

    -- Sessão (e, em cascata, o push), identidades, preferências e notificações (475, A11).
    DELETE FROM public.sessions WHERE user_id = v_user;
    DELETE FROM public.auth_identities WHERE user_id = v_user;
    DELETE FROM public.notifications WHERE user_id = v_user;
    DELETE FROM public.notification_preferences WHERE user_id = v_user;
    DELETE FROM public.notification_email_states WHERE user_id = v_user;
    DELETE FROM public.notification_digest_states WHERE user_id = v_user;

    UPDATE public.users SET status = 'deleted', deleted_at = p_now, updated_at = now()
    WHERE id = v_user;
    UPDATE public.account_deletion_requests
    SET status = 'waiting_lock', access_removed_at = p_now
    WHERE id = p_request;
    RETURN QUERY SELECT 'ok'::text, v_user, v_email::text, v_name, v_left, v_keys, v_staff;
  END
  $$;

-- Etapa 2, a trava da lápide: igual à de 20270303100000, com a trava também nos casamentos de
-- que ela participou. A lápide (20270305100000) não muda: o que ela zerava já passou ao dono.
CREATE OR REPLACE FUNCTION lock_account_tombstone(p_request uuid)
  RETURNS TABLE (result text, user_id uuid, wedding_ids uuid[], email text, name text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid;
    v_status public.account_deletion_status;
    v_ids uuid[];
    v_email text;
    v_name text;
  BEGIN
    SELECT r.user_id INTO v_user FROM public.account_deletion_requests r WHERE r.id = p_request;
    IF v_user IS NULL THEN
      RETURN QUERY SELECT 'not_pending'::text, NULL::uuid, NULL::uuid[], NULL::text, NULL::text;
      RETURN;
    END IF;
    PERFORM public.lock_account_email(v_user);
    -- Numa passada só, na ordem única: os marcados e os de que ela participou (o contato).
    PERFORM 1 FROM public.weddings w
    WHERE w.account_deletion_request_id = p_request
       OR w.id IN (SELECT m.wedding_id FROM public.memberships m WHERE m.user_id = v_user)
    ORDER BY w.id FOR UPDATE;
    SELECT coalesce(array_agg(w.id ORDER BY w.id), '{}') INTO v_ids
    FROM public.weddings w WHERE w.account_deletion_request_id = p_request;
    PERFORM 1 FROM public.payments p WHERE p.wedding_id = ANY (v_ids) ORDER BY p.id FOR UPDATE;
    PERFORM 1 FROM public.referrers r WHERE r.user_id = v_user FOR UPDATE;
    SELECT u.email::text, u.name INTO v_email, v_name FROM public.users u
    WHERE u.id = v_user FOR UPDATE;
    SELECT r.status INTO v_status FROM public.account_deletion_requests r
    WHERE r.id = p_request FOR UPDATE;
    IF v_status IS DISTINCT FROM 'waiting_lock' OR v_email IS NULL THEN
      RETURN QUERY SELECT 'not_pending'::text, v_user, NULL::uuid[], NULL::text, NULL::text;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'ok'::text, v_user, v_ids, v_email, v_name;
  END
  $$;
