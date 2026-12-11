-- Fim dos 7 dias da exclusão da conta: o acesso sai, as travas seguram a lápide e a
-- lápide apaga o que identifica a pessoa (card 82, C3; Conta RN10 a RN13; decisões
-- 471, 474(A15), 475(A5, A11, A13) e 484(8)). Sem volta (M2): `deleted` fica no enum
-- sem uso; para tornar o e-mail obrigatório de novo, primeiro dê um endereço técnico
-- às linhas já em lápide e só depois o NOT NULL.

-- A conta ------------------------------------------------------------------------
ALTER TABLE "users" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;
-- Só a lápide tem e-mail nulo (padrão da decisão 180), e então nome e avatar também.
ALTER TABLE "users" ADD CONSTRAINT "chk_users_email_deleted"
  CHECK ("email" IS NOT NULL OR "status" = 'deleted');
ALTER TABLE "users" ADD CONSTRAINT "chk_users_deleted_at"
  CHECK (("status" = 'deleted') = ("deleted_at" IS NOT NULL));
ALTER TABLE "users" ADD CONSTRAINT "chk_users_tombstone"
  CHECK ("email" IS NOT NULL OR ("name" IS NULL AND "avatar_key" IS NULL));

-- O nome da assessoria sai com a lápide (484(14)): nulo só com o Referrer inativo, e o
-- Referrer não volta a ativo sem nome.
ALTER TABLE "planners" ALTER COLUMN "credit_name" DROP NOT NULL;
CREATE FUNCTION planners_credit_name_guard() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NEW.credit_name IS NULL AND NOT EXISTS (
         SELECT 1 FROM public.referrers r WHERE r.id = NEW.referrer_id AND r.status = 'inactive') THEN
      RAISE EXCEPTION 'credit_name nulo só com o Referrer inativo'
        USING ERRCODE = '23514', CONSTRAINT = 'chk_planners_credit_name_deleted';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER trg_planners_credit_name_guard
  BEFORE INSERT OR UPDATE OF credit_name ON "planners"
  FOR EACH ROW EXECUTE FUNCTION planners_credit_name_guard();
CREATE FUNCTION referrers_credit_name_guard() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NEW.status <> 'inactive' AND EXISTS (
         SELECT 1 FROM public.planners p WHERE p.referrer_id = NEW.id AND p.credit_name IS NULL) THEN
      RAISE EXCEPTION 'o Referrer sem nome da assessoria não volta a ativo'
        USING ERRCODE = '23514', CONSTRAINT = 'chk_planners_credit_name_deleted';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER trg_referrers_credit_name_guard
  BEFORE UPDATE OF status ON "referrers"
  FOR EACH ROW EXECUTE FUNCTION referrers_credit_name_guard();

-- O pedido: a trava que segura a lápide e o aviso da véspera ----------------------
ALTER TABLE "account_deletion_requests"
  ADD COLUMN "hold_kind" TEXT,
  ADD COLUMN "hold_until" TIMESTAMPTZ(3),
  ADD COLUMN "eve_notified_at" TIMESTAMPTZ(3);
ALTER TABLE "account_deletion_requests" ADD CONSTRAINT "chk_account_deletion_requests_hold"
  CHECK (("hold_kind" IS NULL AND "hold_until" IS NULL)
         OR ("status" = 'waiting_lock' AND "hold_kind" IN
             ('refund_window', 'refund_in_progress', 'dispute', 'wedding_blocked',
              'payout_processing')));
ALTER TABLE "account_deletion_requests" ADD CONSTRAINT "chk_account_deletion_requests_access"
  CHECK ("status" NOT IN ('waiting_lock', 'completed') OR "access_removed_at" IS NOT NULL);

-- O que as funções do dono kore_rls tocam ------------------------------------------
GRANT UPDATE ("status", "deleted_at", "email", "name", "avatar_key", "updated_at")
  ON "users" TO kore_rls;
GRANT DELETE ON "sessions", "notifications", "notification_preferences",
  "notification_email_states", "notification_digest_states", "login_challenges",
  "email_change_requests", "email_changes", "event_staff_accesses" TO kore_rls;
GRANT SELECT ON "memberships", "partners", "login_challenges", "notification_preferences",
  "notification_email_states", "notification_digest_states" TO kore_rls;
GRANT UPDATE ("removed_at", "removed_by_user_id") ON "memberships" TO kore_rls;
GRANT UPDATE ("user_id") ON "partners" TO kore_rls;
GRANT UPDATE ("status", "deactivated_at", "updated_at") ON "referrers" TO kore_rls;
GRANT UPDATE ("revoked_at", "revoked_reason", "updated_at") ON "event_staff_accesses"
  TO kore_rls;
GRANT SELECT, DELETE ON "access_invitations" TO kore_rls;
GRANT UPDATE ("email", "accepted_for_email", "revoked_at", "token_encrypted")
  ON "access_invitations" TO kore_rls;
GRANT SELECT ("id", "data", "action", "entity_id"), UPDATE ("data") ON "application_logs" TO kore_rls;
GRANT UPDATE ("credit_name", "phone", "whatsapp", "updated_at") ON "planners" TO kore_rls;
GRANT SELECT ON "payments", "payouts" TO kore_rls;
GRANT SELECT, UPDATE ("removed_at") ON "organization_members" TO kore_rls;
GRANT SELECT, UPDATE ("name") ON "organizations" TO kore_rls;
GRANT UPDATE ("hold_kind", "hold_until", "eve_notified_at", "status", "access_removed_at",
              "completed_at") ON "account_deletion_requests" TO kore_rls;

-- As travas do casamento (Retenção RN06; a mesma leitura da prévia) -----------------
-- Por prioridade: o que não tem data primeiro. Interna: quem chama confere o acesso.
CREATE FUNCTION account_deletion_wedding_holds(p_wedding uuid, p_now timestamptz)
  RETURNS TABLE (kind text, until timestamptz, prio integer)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT h.kind, h.until, h.prio FROM (
      SELECT 'dispute'::text AS kind, NULL::timestamptz AS until, 1 AS prio
      WHERE EXISTS (SELECT 1 FROM public.payments p
                    WHERE p.wedding_id = p_wedding AND p.status = 'disputed')
      UNION ALL
      SELECT 'refund_in_progress', NULL, 2
      WHERE EXISTS (SELECT 1 FROM public.payments p
                    WHERE p.wedding_id = p_wedding AND p.status = 'refund_requested')
      UNION ALL
      SELECT 'wedding_blocked', NULL, 3
      WHERE EXISTS (SELECT 1 FROM public.weddings w
                    WHERE w.id = p_wedding AND w.blocked_at IS NOT NULL)
      UNION ALL
      -- O prazo de desistir é o da cobrança: o mesmo recorte do Desistir (RN03; 345(1)).
      SELECT 'refund_window', x.until, 4 FROM (
        SELECT (((p.paid_at AT TIME ZONE COALESCE(w.timezone, 'America/Sao_Paulo'))::date + 8)
                  ::timestamp AT TIME ZONE COALESCE(w.timezone, 'America/Sao_Paulo'))
                 - interval '1 millisecond' AS until
        FROM public.payments p JOIN public.weddings w ON w.id = p.wedding_id
        WHERE p.wedding_id = p_wedding AND p.status = 'paid'
          AND p.applied_at IS NOT NULL AND p.paid_at IS NOT NULL
          AND (p.kind = 'publication' OR (
            NOT EXISTS (
              SELECT 1 FROM public.payments e
              WHERE e.wedding_id = p.wedding_id AND e.kind = 'extension' AND e.id <> p.id
                AND e.applied_at IS NOT NULL AND e.status IN ('paid', 'disputed')
                AND e.period_start > p.period_start)
            AND NOT public.wedding_courtesy_from(p.wedding_id, p.period_end)))
        ORDER BY 1 DESC LIMIT 1) x
      WHERE x.until > p_now) h
    ORDER BY h.prio
  $$;

-- As travas do pedido: as dos casamentos marcados e o repasse em processamento.
CREATE FUNCTION account_deletion_request_holds(p_request uuid, p_now timestamptz)
  RETURNS TABLE (kind text, wedding_id uuid, until timestamptz)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT h.kind, w.id, h.until
    FROM public.weddings w
    CROSS JOIN LATERAL public.account_deletion_wedding_holds(w.id, p_now) h
    WHERE w.account_deletion_request_id = p_request
    UNION ALL
    SELECT 'payout_processing', NULL::uuid, NULL::timestamptz
    WHERE EXISTS (
      SELECT 1 FROM public.payouts po
      JOIN public.referrers r ON r.id = po.referrer_id
      JOIN public.account_deletion_requests q ON q.user_id = r.user_id AND q.id = p_request
      WHERE po.status = 'processing')
  $$;

-- A trava de um casamento da conta que já saiu, para quem o vê (S2): só o tipo e a
-- data, nunca a linha do pedido (Peneira A1). Dono, colaboradora ou Ver como o casal.
CREATE FUNCTION wedding_account_deletion_hold(p_wedding uuid, p_now timestamptz)
  RETURNS TABLE (kind text, until timestamptz)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT h.kind, h.until
    FROM public.weddings w
    JOIN public.account_deletion_requests q
      ON q.id = w.account_deletion_request_id AND q.status = 'waiting_lock'
    CROSS JOIN LATERAL (
      SELECT x.kind, x.until FROM (
        SELECT y.kind, y.until, y.prio FROM public.account_deletion_wedding_holds(w.id, p_now) y
        UNION ALL
        SELECT 'payout_processing', NULL::timestamptz, 5
        WHERE q.hold_kind = 'payout_processing') x
      ORDER BY x.prio LIMIT 1) h
    WHERE w.id = p_wedding
      AND (p_wedding IN (SELECT public.active_wedding_ids())
           OR EXISTS (
                SELECT 1 FROM public.support_sessions s
                WHERE s.id = NULLIF(current_setting('app.support_session_id', true), '')::uuid
                  AND s.wedding_id = p_wedding AND s.ended_at IS NULL))
  $$;

-- O Admin lê o mesmo, sem sessão de pessoa: a conexão do backoffice.
CREATE FUNCTION account_deletion_hold_of_wedding(p_wedding uuid, p_now timestamptz)
  RETURNS TABLE (kind text, until timestamptz)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT h.kind, h.until
    FROM public.weddings w
    JOIN public.account_deletion_requests q
      ON q.id = w.account_deletion_request_id AND q.status = 'waiting_lock'
    CROSS JOIN LATERAL (
      SELECT x.kind, x.until FROM (
        SELECT y.kind, y.until, y.prio FROM public.account_deletion_wedding_holds(w.id, p_now) y
        UNION ALL
        SELECT 'payout_processing', NULL::timestamptz, 5
        WHERE q.hold_kind = 'payout_processing') x
      ORDER BY x.prio LIMIT 1) h
    WHERE w.id = p_wedding
  $$;

-- Os pedidos que o job do dia pega: o prazo chegou (data em Brasília) ou o acesso já
-- saiu e a lápide espera.
CREATE FUNCTION account_deletion_due(p_today date) RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT r.id FROM public.account_deletion_requests r
    WHERE (r.status = 'scheduled' AND r.access_ends_on <= p_today)
       OR r.status = 'waiting_lock'
    ORDER BY r.requested_at, r.id
  $$;

-- A véspera: o aviso sai uma vez, no dia anterior ao fim do acesso (ou no que o job
-- alcançar), enquanto o pedido ainda pode ser cancelado.
CREATE FUNCTION account_deletion_eve_due(p_today date) RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT r.id FROM public.account_deletion_requests r
    WHERE r.status = 'scheduled' AND r.eve_notified_at IS NULL
      AND r.access_ends_on = p_today + 1
    ORDER BY r.requested_at, r.id
  $$;

CREATE FUNCTION mark_account_deletion_eve(p_request uuid, p_now timestamptz) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    UPDATE public.account_deletion_requests
    SET eve_notified_at = p_now
    WHERE id = p_request AND status = 'scheduled' AND eve_notified_at IS NULL;
    RETURN FOUND;
  END
  $$;

-- Etapa 1: o acesso sai (RN10) --------------------------------------------------------
-- Mesma ordem de trava do pedido e do Cancelar (e-mail, Wedding, Referrer, User,
-- pedido): o job e o Cancelar em paralelo se enfileiram, e quem chega depois relê
-- o estado. Resultado: ok · not_due (cancelado, já feito ou o prazo não chegou) ·
-- not_found. O que o TypeScript precisa para os e-mails e o log volta em jsonb.
CREATE FUNCTION remove_account_access(p_request uuid, p_now timestamptz, p_today date)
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
    v_other_email public.citext;
    v_other_user uuid;
    v_other_name text;
    v_contact jsonb;
    v_rows int;
    v_left jsonb := '[]';
    v_keys jsonb := '[]';
    v_staff jsonb := '[]';
    v_ids uuid[];
  BEGIN
    SELECT r.user_id INTO v_user FROM public.account_deletion_requests r WHERE r.id = p_request;
    IF v_user IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb,
        NULL::jsonb, NULL::jsonb; RETURN;
    END IF;
    PERFORM public.lock_account_email(v_user);
    PERFORM 1 FROM public.weddings w
    WHERE w.id IN (SELECT m.wedding_id FROM public.memberships m
                   WHERE m.user_id = v_user AND m.removed_at IS NULL)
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
        -- O contato do casal é o e-mail dela: passa ao e-mail de login do outro dono, nunca
        -- fica nulo havendo dono (RN12; 470(3); 484(14)). Sem dono, fica nulo até o expurgo.
        v_contact := '{}'::jsonb;
        SELECT u.email, u.id, u.name INTO v_other_email, v_other_user, v_other_name
        FROM public.memberships o JOIN public.users u ON u.id = o.user_id
        WHERE o.wedding_id = v_membership.wedding_id AND o.role = 'owner'
          AND o.removed_at IS NULL AND o.user_id <> v_user AND u.status <> 'deleted'
        ORDER BY o.created_at, o.id LIMIT 1;
        IF v_other_email IS NOT NULL THEN
          UPDATE public.weddings SET contact_email = v_other_email, updated_at = now()
          WHERE id = v_membership.wedding_id AND contact_email = v_email;
          GET DIAGNOSTICS v_rows = ROW_COUNT;
          IF v_rows > 0 THEN
            v_contact := jsonb_build_object('contact', 'repointed',
              'contactToUserId', v_other_user, 'contactToEmail', v_other_email::text,
              'contactToName', v_other_name);
          END IF;
        ELSE
          UPDATE public.weddings SET contact_email = NULL, updated_at = now()
          WHERE id = v_membership.wedding_id AND contact_email = v_email;
          GET DIAGNOSTICS v_rows = ROW_COUNT;
          IF v_rows > 0 THEN
            v_contact := jsonb_build_object('contact', 'cleared',
              'moneyPending', EXISTS (
                SELECT 1 FROM public.payments p
                WHERE p.wedding_id = v_membership.wedding_id
                  AND p.status IN ('pending', 'refund_requested', 'disputed')));
          END IF;
        END IF;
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
      v_left := v_left || (jsonb_build_object(
        'weddingId', v_membership.wedding_id, 'membershipId', v_membership.id,
        'role', v_membership.role) || coalesce(v_contact, '{}'::jsonb));
      v_contact := '{}'::jsonb;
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

-- Etapa 2, a trava: tudo o que a lápide toca, na mesma ordem (e-mail, Wedding,
-- Payment, Referrer, User, pedido). Resultado: ok · not_pending (cancelado, feito ou
-- ainda sem o acesso removido).
CREATE FUNCTION lock_account_tombstone(p_request uuid)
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
    SELECT coalesce(array_agg(w.id ORDER BY w.id), '{}') INTO v_ids FROM (
      SELECT w.id FROM public.weddings w
      WHERE w.account_deletion_request_id = p_request ORDER BY w.id FOR UPDATE) w;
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

-- O que segura a lápide fica no pedido (hold_kind e hold_until), para a fila do Admin.
CREATE FUNCTION set_account_deletion_hold(p_request uuid, p_kind text, p_until timestamptz)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_first boolean;
  BEGIN
    -- Verdadeiro na primeira vez que a lápide espera: o e-mail do acesso encerrado sai uma vez.
    SELECT r.hold_kind IS NULL INTO v_first FROM public.account_deletion_requests r
    WHERE r.id = p_request AND r.status = 'waiting_lock' FOR UPDATE;
    IF v_first IS NULL THEN RETURN false; END IF;
    UPDATE public.account_deletion_requests
    SET hold_kind = p_kind, hold_until = p_until
    WHERE id = p_request;
    RETURN v_first;
  END
  $$;

-- Etapa 2, a lápide (RN11), com os casamentos marcados já expurgados pelo job. Ficam
-- o id, o status, o `deleted_at`, o pedido e o que a lei manda guardar (474, A15); o
-- e-mail fica livre. As cópias do e-mail saem das tabelas e do jsonb dos logs e dos
-- Alert, cada endereço que a pessoa teve (as trocas de e-mail).
CREATE FUNCTION tombstone_account(p_request uuid, p_now timestamptz) RETURNS void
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
    IF v_emails IS NULL THEN RETURN; END IF;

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
    UPDATE public.account_deletion_requests
    SET status = 'completed', completed_at = p_now, hold_kind = NULL, hold_until = NULL
    WHERE id = p_request;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'account_deletion_wedding_holds(uuid, timestamptz)',
    'account_deletion_request_holds(uuid, timestamptz)',
    'wedding_account_deletion_hold(uuid, timestamptz)',
    'account_deletion_hold_of_wedding(uuid, timestamptz)',
    'account_deletion_due(date)',
    'account_deletion_eve_due(date)',
    'mark_account_deletion_eve(uuid, timestamptz)',
    'remove_account_access(uuid, timestamptz, date)',
    'lock_account_tombstone(uuid)',
    'set_account_deletion_hold(uuid, text, timestamptz)',
    'tombstone_account(uuid, timestamptz)',
    'planners_credit_name_guard()',
    'referrers_credit_name_guard()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO kore_rls', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION
  account_deletion_wedding_holds(uuid, timestamptz),
  account_deletion_request_holds(uuid, timestamptz),
  account_deletion_hold_of_wedding(uuid, timestamptz),
  account_deletion_due(date),
  account_deletion_eve_due(date),
  mark_account_deletion_eve(uuid, timestamptz),
  remove_account_access(uuid, timestamptz, date),
  lock_account_tombstone(uuid),
  set_account_deletion_hold(uuid, text, timestamptz),
  tombstone_account(uuid, timestamptz)
  TO kore_backoffice;
GRANT EXECUTE ON FUNCTION wedding_account_deletion_hold(uuid, timestamptz)
  TO kore_app, kore_support;
