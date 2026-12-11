-- Pedir e cancelar a exclusão da conta (card 82, C2; Conta RN08, RN09, RN14 e RN17;
-- decisões 471, 484(1), (3) e (8)). A tabela nova tem RLS: a pessoa lê só o próprio
-- pedido, e toda escrita passa por função SECURITY DEFINER.

CREATE TYPE "account_deletion_origin" AS ENUM ('self', 'admin');
CREATE TYPE "account_deletion_status" AS ENUM
  ('scheduled', 'canceled', 'waiting_lock', 'completed');

CREATE TABLE "account_deletion_requests" (
  "id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "user_id" UUID NOT NULL,
  "origin" "account_deletion_origin" NOT NULL,
  "admin_user_id" UUID,
  "reason" TEXT,
  "requested_at" TIMESTAMPTZ(3) NOT NULL,
  "received_at" DATE,
  "access_ends_on" DATE NOT NULL,
  "status" "account_deletion_status" NOT NULL DEFAULT 'scheduled',
  "canceled_at" TIMESTAMPTZ(3),
  "access_removed_at" TIMESTAMPTZ(3),
  "completed_at" TIMESTAMPTZ(3),
  "response_due_on" DATE,
  "answered_at" TIMESTAMPTZ(3),
  CONSTRAINT "account_deletion_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chk_account_deletion_requests_origin"
    CHECK ("origin" = 'admin' OR "admin_user_id" IS NULL),
  CONSTRAINT "chk_account_deletion_requests_canceled"
    CHECK (("status" = 'canceled') = ("canceled_at" IS NOT NULL))
);
ALTER TABLE "account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "account_deletion_requests"
  ADD CONSTRAINT "account_deletion_requests_admin_user_id_fkey"
  FOREIGN KEY ("admin_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "idx_account_deletion_requests_user_id"
  ON "account_deletion_requests" ("user_id", "requested_at" DESC);
-- Um pedido aberto por pessoa.
CREATE UNIQUE INDEX "uq_account_deletion_requests_open"
  ON "account_deletion_requests" ("user_id") WHERE "status" IN ('scheduled', 'waiting_lock');

ALTER TABLE "account_deletion_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "account_deletion_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "account_deletion_requests_own_select" ON "account_deletion_requests"
  FOR SELECT TO kore_app USING ("user_id" = current_user_id());
-- Os privilégios padrão dão tudo aos dois papéis: ficam só as leituras.
REVOKE ALL ON "account_deletion_requests" FROM kore_app, kore_backoffice;
GRANT SELECT ("id", "user_id", "origin", "requested_at", "access_ends_on", "status",
              "canceled_at")
  ON "account_deletion_requests" TO kore_app;
GRANT SELECT ON "account_deletion_requests" TO kore_backoffice;
GRANT SELECT, INSERT, UPDATE ON "account_deletion_requests" TO kore_rls;

-- O casamento que sai junto com a conta (Conta RN08 e RN13). O kore_app não tem
-- UPDATE na tabela (só por coluna), então a coluna nova só muda por função.
ALTER TABLE "weddings" ADD COLUMN "account_deletion_request_id" UUID;
ALTER TABLE "weddings" ADD CONSTRAINT "weddings_account_deletion_request_id_fkey"
  FOREIGN KEY ("account_deletion_request_id") REFERENCES "account_deletion_requests"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "idx_weddings_account_deletion_request_id"
  ON "weddings" ("account_deletion_request_id") WHERE "account_deletion_request_id" IS NOT NULL;
-- Marcado é agendado; e o expurgo zera a marca (CHECK próprio, sem recriar os da
-- lápide que já existem: a ordem das branches não apaga condição).
ALTER TABLE "weddings" ADD CONSTRAINT "chk_weddings_account_deletion_marked"
  CHECK ("account_deletion_request_id" IS NULL OR "deletion_scheduled_for" IS NOT NULL);
ALTER TABLE "weddings" ADD CONSTRAINT "chk_weddings_account_deletion_tombstone"
  CHECK ("status" <> 'purged' OR "account_deletion_request_id" IS NULL);

GRANT SELECT ("account_deletion_request_id") ON "weddings" TO kore_rls;
GRANT UPDATE ("deletion_scheduled_for", "deletion_requested_by_user_id",
              "account_deletion_request_id") ON "weddings" TO kore_rls;

-- Os casamentos de que o pedido da pessoa cuida: aqueles de que é dona e os sem
-- dono que a cerimonialista criou (RN14), travados em ordem de id.
CREATE FUNCTION account_deletion_scope(p_user uuid) RETURNS uuid[]
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT coalesce(array_agg(w.id), '{}') FROM (
      SELECT w.id FROM public.weddings w
      WHERE w.status <> 'purged' AND (
        w.id IN (SELECT m.wedding_id FROM public.memberships m
                 WHERE m.user_id = p_user AND m.role = 'owner' AND m.removed_at IS NULL)
        OR (w.created_by_user_id = p_user AND w.referral_source = 'created_by_planner'
            AND EXISTS (SELECT 1 FROM public.referrers r
                        WHERE r.id = w.referrer_id AND r.user_id = p_user AND r.kind = 'planner')
            AND NOT EXISTS (SELECT 1 FROM public.memberships m
                            WHERE m.wedding_id = w.id AND m.role = 'owner'
                              AND m.removed_at IS NULL)))
      ORDER BY w.id FOR UPDATE) w
  $$;

-- Quem fica com o casamento além da pessoa: dono ativo, sem pedido aberto.
CREATE FUNCTION account_deletion_has_staying_owner(p_wedding uuid, p_user uuid)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.wedding_id = p_wedding AND m.role = 'owner' AND m.removed_at IS NULL
        AND m.user_id <> p_user
        AND NOT EXISTS (SELECT 1 FROM public.account_deletion_requests r
                        WHERE r.user_id = m.user_id
                          AND r.status IN ('scheduled', 'waiting_lock')))
  $$;

-- O e-mail da conta não muda enquanto o pedido a trava: travado e relido até
-- estabilizar (a ordem única: e-mail, Wedding, Referrer, User, pedido).
CREATE FUNCTION lock_account_email(p_user uuid) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_email public.citext;
    v_locked public.citext;
  BEGIN
    FOR i IN 1..5 LOOP
      SELECT u.email INTO v_email FROM public.users u WHERE u.id = p_user;
      IF v_email IS NULL THEN RETURN false; END IF;
      PERFORM public.lock_login_email(v_email);
      SELECT u.email INTO v_locked FROM public.users u WHERE u.id = p_user;
      IF v_locked = v_email THEN RETURN true; END IF;
    END LOOP;
    RETURN false;
  END
  $$;

-- O pedido (Conta RN08, RN09, RN14 e RN17). Resultado: ok · scheduled (já há um
-- pedido aberto) · not_allowed (staff ou conta que não está ativa) ·
-- recent_access_change (um Cancelar de troca de e-mail ainda vale) · not_found.
-- Os casamentos em que a pessoa é a única dona (ou os outros donos já pediram) e
-- os sem dono que a cerimonialista criou ganham a data e a marca; o que já tem
-- exclusão agendada pelo casal fica como está.
CREATE FUNCTION request_account_deletion(p_id uuid, p_user uuid,
                                         p_origin account_deletion_origin, p_admin uuid,
                                         p_reason text, p_received_on date, p_ends_on date,
                                         p_now timestamptz)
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
    IF v_user.status <> 'active' OR v_user.platform_role <> 'none' THEN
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

    INSERT INTO public.account_deletion_requests
      (id, created_at, user_id, origin, admin_user_id, reason, requested_at, received_at,
       access_ends_on, status)
    VALUES (p_id, p_now, p_user, p_origin, p_admin, p_reason, p_now, p_received_on, p_ends_on,
            'scheduled');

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

-- Desfaz o pedido aberto e a marca dos casamentos (os do pedido e os que um
-- pedido do outro dono marcou por causa dela). Quem chama já travou o e-mail, os
-- casamentos, a indicadora e a conta. Devolve os casamentos que voltaram; nulo
-- sem pedido a desfazer (só `scheduled`: com o acesso já removido não há volta).
CREATE FUNCTION cancel_open_account_deletion(p_user uuid, p_now timestamptz) RETURNS uuid[]
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_request uuid;
    v_back uuid[];
  BEGIN
    SELECT r.id INTO v_request FROM public.account_deletion_requests r
    WHERE r.user_id = p_user AND r.status = 'scheduled' FOR UPDATE;
    IF v_request IS NULL THEN RETURN NULL; END IF;
    UPDATE public.account_deletion_requests SET status = 'canceled', canceled_at = p_now
    WHERE id = v_request;
    WITH back AS (
      UPDATE public.weddings
      SET deletion_scheduled_for = NULL, deletion_requested_by_user_id = NULL,
          account_deletion_request_id = NULL, updated_at = now()
      WHERE account_deletion_request_id IS NOT NULL
        AND (account_deletion_request_id = v_request
             -- O pedido do outro dono contava com este para o casamento sair: com
             -- esta dona ficando, ele fica.
             OR id IN (SELECT m.wedding_id FROM public.memberships m
                       WHERE m.user_id = p_user AND m.role = 'owner'
                         AND m.removed_at IS NULL))
      RETURNING id)
    SELECT coalesce(array_agg(id ORDER BY id), '{}') INTO v_back FROM back;
    RETURN v_back;
  END
  $$;

-- O Cancelar da exclusão pela própria pessoa. Resultado: ok · none (nenhum pedido
-- a desfazer).
CREATE FUNCTION cancel_account_deletion(p_user uuid, p_now timestamptz)
  RETURNS TABLE (result text, wedding_ids uuid[])
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_back uuid[];
  BEGIN
    PERFORM public.lock_account_email(p_user);
    -- Os casamentos de que a pessoa é dona e os marcados pelo pedido dela, em
    -- ordem de id, e depois a indicadora e a conta.
    PERFORM 1 FROM public.weddings w
    WHERE w.id IN (SELECT m.wedding_id FROM public.memberships m
                   WHERE m.user_id = p_user AND m.removed_at IS NULL)
       OR w.account_deletion_request_id IN (
            SELECT r.id FROM public.account_deletion_requests r WHERE r.user_id = p_user)
    ORDER BY w.id FOR UPDATE;
    PERFORM 1 FROM public.referrers r WHERE r.user_id = p_user FOR UPDATE;
    PERFORM 1 FROM public.users u WHERE u.id = p_user FOR UPDATE;
    v_back := public.cancel_open_account_deletion(p_user, p_now);
    IF v_back IS NULL THEN
      RETURN QUERY SELECT 'none'::text, NULL::uuid[]; RETURN;
    END IF;
    RETURN QUERY SELECT 'ok'::text, v_back;
  END
  $$;

-- O login precisa saber, antes de a sessão ter dono, se a pessoa está nos 7 dias:
-- só um booleano, para o kore_app (que a RLS da tabela não deixa ler sem sessão).
CREATE FUNCTION account_deletion_open(p_user uuid) RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.account_deletion_requests r
                   WHERE r.user_id = p_user AND r.status IN ('scheduled', 'waiting_lock'))
  $$;

-- O pedido do outro dono, só como um booleano (Peneira A1): para os donos e o Ver
-- como o casal. A tabela, a RLS não mostra.
CREATE FUNCTION wedding_other_owner_deletion(p_wedding uuid) RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.memberships m
      JOIN public.account_deletion_requests r
        ON r.user_id = m.user_id AND r.status IN ('scheduled', 'waiting_lock')
      WHERE m.wedding_id = p_wedding AND m.role = 'owner' AND m.removed_at IS NULL
        AND m.user_id IS DISTINCT FROM public.current_user_id())
    WHERE p_wedding IN (SELECT public.owned_wedding_ids())
       OR EXISTS (
            SELECT 1 FROM public.support_sessions s
            WHERE s.id = NULLIF(current_setting('app.support_session_id', true), '')::uuid
              AND s.wedding_id = p_wedding AND s.ended_at IS NULL)
  $$;

-- S3: os casamentos que o Cancelar devolve com a pessoa sozinha, porque o outro
-- dono já saiu ou pediu para sair. Só os da própria pessoa.
CREATE FUNCTION account_deletion_sole_owner_weddings() RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT w.id FROM public.weddings w
    JOIN public.account_deletion_requests me
      ON me.id = w.account_deletion_request_id AND me.user_id = public.current_user_id()
         AND me.status = 'scheduled'
    WHERE EXISTS (
      SELECT 1 FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      WHERE m.wedding_id = w.id AND m.role = 'owner' AND m.user_id <> me.user_id
        AND ((m.removed_at IS NULL AND EXISTS (
                SELECT 1 FROM public.account_deletion_requests r
                WHERE r.user_id = m.user_id AND r.status IN ('scheduled', 'waiting_lock')))
             OR (m.removed_at IS NOT NULL AND u.status::text = 'deleted')))
    ORDER BY w.id
  $$;

-- O Cancelar da troca de e-mail cancela também a exclusão pedida depois dela (D4):
-- o retorno ganha a coluna deletion_canceled, então a função é recriada.
DROP FUNCTION cancel_email_change(text, timestamptz, uuid);
CREATE FUNCTION cancel_email_change(p_token_hash text, p_now timestamptz, p_alert_id uuid)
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
    v_deletion := public.cancel_open_account_deletion(v_change.user_id, p_now);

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
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'account_deletion_scope(uuid)',
    'account_deletion_has_staying_owner(uuid, uuid)',
    'lock_account_email(uuid)',
    'request_account_deletion(uuid, uuid, account_deletion_origin, uuid, text, date, date, timestamptz)',
    'cancel_open_account_deletion(uuid, timestamptz)',
    'cancel_account_deletion(uuid, timestamptz)',
    'account_deletion_open(uuid)',
    'wedding_other_owner_deletion(uuid)',
    'account_deletion_sole_owner_weddings()',
    'cancel_email_change(text, timestamptz, uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO kore_rls', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION
  request_account_deletion(uuid, uuid, account_deletion_origin, uuid, text, date, date,
                           timestamptz),
  cancel_account_deletion(uuid, timestamptz),
  cancel_email_change(text, timestamptz, uuid)
  TO kore_backoffice;
GRANT EXECUTE ON FUNCTION wedding_other_owner_deletion(uuid) TO kore_app, kore_support;
GRANT EXECUTE ON FUNCTION account_deletion_sole_owner_weddings() TO kore_app;
GRANT EXECUTE ON FUNCTION account_deletion_open(uuid) TO kore_app, kore_backoffice;
