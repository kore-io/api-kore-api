-- Trocar o próprio e-mail (card 82, C1; Conta RN01 a RN07; decisões 470 e 484).
-- As tabelas novas têm RLS: cada pessoa lê só as próprias linhas, e toda escrita
-- passa por função SECURITY DEFINER (484(8)).

-- O pedido: o código enviado ao endereço novo. Tabela própria, e não a do login:
-- um LoginChallenge verificado cria conta.
CREATE TABLE "email_change_requests" (
  "id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "user_id" UUID NOT NULL,
  "new_email" CITEXT NOT NULL,
  "code_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "consumed_at" TIMESTAMPTZ(3),
  "invalidated_at" TIMESTAMPTZ(3),
  CONSTRAINT "email_change_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "idx_email_change_requests_user_id_created_at"
  ON "email_change_requests" ("user_id", "created_at" DESC);
ALTER TABLE "email_change_requests" ADD CONSTRAINT "email_change_requests_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A troca feita, com o token do Cancelar (só o hash) e o que ela reapontou.
CREATE TABLE "email_changes" (
  "id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "user_id" UUID NOT NULL,
  "old_email" CITEXT NOT NULL,
  "new_email" CITEXT NOT NULL,
  "cancel_token_hash" TEXT NOT NULL,
  "changed_at" TIMESTAMPTZ(3) NOT NULL,
  "cancel_expires_at" TIMESTAMPTZ(3) NOT NULL,
  "canceled_at" TIMESTAMPTZ(3),
  "repointed_wedding_ids" UUID[] NOT NULL DEFAULT '{}',
  "repointed_invitation_ids" UUID[] NOT NULL DEFAULT '{}',
  CONSTRAINT "email_changes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "uq_email_changes_cancel_token_hash"
  ON "email_changes" ("cancel_token_hash");
CREATE INDEX "idx_email_changes_user_id_changed_at"
  ON "email_changes" ("user_id", "changed_at" DESC);
-- O e-mail reservado: o antigo de um Cancelar que ainda vale (484(1)).
CREATE INDEX "idx_email_changes_old_email_open"
  ON "email_changes" ("old_email") WHERE "canceled_at" IS NULL;
ALTER TABLE "email_changes" ADD CONSTRAINT "email_changes_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_change_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "email_change_requests" FORCE ROW LEVEL SECURITY;
ALTER TABLE "email_changes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "email_changes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "email_change_requests_own_select" ON "email_change_requests"
  FOR SELECT TO kore_app USING ("user_id" = current_user_id());
CREATE POLICY "email_changes_own_select" ON "email_changes"
  FOR SELECT TO kore_app USING ("user_id" = current_user_id());
-- Os privilégios padrão dão tudo aos dois papéis: aqui ficam só as leituras, sem
-- os hashes para o kore_app.
REVOKE ALL ON "email_change_requests", "email_changes" FROM kore_app, kore_backoffice;
GRANT SELECT ("id", "created_at", "user_id", "new_email", "expires_at", "attempts",
              "consumed_at", "invalidated_at")
  ON "email_change_requests" TO kore_app;
GRANT SELECT ("id", "created_at", "user_id", "old_email", "new_email", "changed_at",
              "cancel_expires_at", "canceled_at")
  ON "email_changes" TO kore_app;
GRANT SELECT ON "email_change_requests", "email_changes" TO kore_backoffice;

-- A chave Pix que só vale depois do Cancelar (484(2)), gravada na própria chave
-- para quem já a lê ver o porquê.
ALTER TABLE "pix_keys" ADD COLUMN "activation_cause" TEXT
  CONSTRAINT "chk_pix_keys_activation_cause" CHECK ("activation_cause" = 'email_change');
ALTER TABLE "referrer_pix_keys" ADD COLUMN "activation_cause" TEXT
  CONSTRAINT "chk_referrer_pix_keys_activation_cause"
    CHECK ("activation_cause" = 'email_change');
GRANT SELECT ("activation_cause") ON "pix_keys" TO kore_app, kore_support;
GRANT SELECT ("activation_cause") ON "referrer_pix_keys" TO kore_app;
-- O repasse retido pelo Cancelar não volta sozinho com a próxima chave: espera o
-- Admin.
ALTER TABLE "payouts" ADD COLUMN "manual_hold" BOOLEAN NOT NULL DEFAULT false;

-- O e-mail só muda por função (470(2)).
REVOKE UPDATE ("email") ON "users" FROM kore_app;

GRANT SELECT, INSERT, UPDATE ON "email_change_requests", "email_changes" TO kore_rls;
GRANT UPDATE ("email", "access_email_changed_at", "updated_at") ON "users" TO kore_rls;
GRANT SELECT, UPDATE ("revoked_at") ON "sessions" TO kore_rls;
GRANT SELECT, DELETE ON "auth_identities" TO kore_rls;
GRANT SELECT, UPDATE ("email", "revoked_at", "token_encrypted")
  ON "access_invitations" TO kore_rls;
-- O convite da equipe do evento ao e-mail antigo cai com a troca (RN05).
GRANT SELECT, UPDATE ("revoked_at", "updated_at") ON "event_staff_accesses" TO kore_rls;
GRANT SELECT, UPDATE ("contact_email", "updated_at") ON "weddings" TO kore_rls;
GRANT SELECT ON "referrers", "support_sessions" TO kore_rls;
-- O alerta do Cancelar atualiza o que já estiver aberto (ON CONFLICT).
GRANT SELECT ("data"), UPDATE ("data") ON "alerts" TO kore_rls;
GRANT UPDATE ("status", "hold_reason", "manual_hold", "updated_at") ON "payouts" TO kore_rls;

-- Até quando vale o Cancelar mais longo da pessoa; nulo sem nenhum.
CREATE FUNCTION email_change_cancel_until(p_user uuid, p_now timestamptz) RETURNS timestamptz
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT max(c.cancel_expires_at) FROM public.email_changes c
    WHERE c.user_id = p_user AND c.canceled_at IS NULL AND c.cancel_expires_at > p_now
  $$;

-- O endereço antigo fica reservado enquanto o Cancelar valer: não cria conta nem
-- é destino de outra troca (484(1)). p_except: a própria conta não se barra.
CREATE FUNCTION email_is_reserved(p_email citext, p_now timestamptz, p_except uuid)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.email_changes c
      WHERE c.old_email = p_email AND c.canceled_at IS NULL AND c.cancel_expires_at > p_now
        AND c.user_id IS DISTINCT FROM p_except)
  $$;

-- A mesma trava por e-mail do login (PrismaLoginChallengeStore), até o fim da
-- transação.
CREATE FUNCTION lock_login_email(p_email citext) RETURNS void
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT pg_advisory_xact_lock(hashtextextended('login:' || lower(p_email::text), 0))
  $$;

-- Um pedido novo substitui o anterior.
CREATE FUNCTION create_email_change_request(p_id uuid, p_user uuid, p_new_email citext,
                                            p_code_hash text, p_expires_at timestamptz,
                                            p_now timestamptz)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    UPDATE public.email_change_requests SET invalidated_at = p_now
    WHERE user_id = p_user AND consumed_at IS NULL AND invalidated_at IS NULL;
    INSERT INTO public.email_change_requests
      (id, created_at, user_id, new_email, code_hash, expires_at)
    VALUES (p_id, p_now, p_user, p_new_email, p_code_hash, p_expires_at);
  END
  $$;

-- O código errado: soma a tentativa e, na última, invalida o pedido.
CREATE FUNCTION fail_email_change_attempt(p_id uuid, p_max integer, p_now timestamptz)
  RETURNS integer
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    UPDATE public.email_change_requests
    SET attempts = attempts + 1,
        invalidated_at = CASE WHEN attempts + 1 >= p_max THEN p_now ELSE invalidated_at END
    WHERE id = p_id
    RETURNING attempts
  $$;

-- A troca confirmada, tudo numa transação (Conta RN02 a RN06): o e-mail e a
-- trava de 48 h, as outras sessões e os métodos de login, os convites e o contato
-- do casal. Resultado: ok · expired · not_allowed · too_soon · email_taken.
CREATE FUNCTION apply_own_email_change(p_id uuid, p_request uuid, p_user uuid, p_session uuid,
                                       p_token_hash text, p_now timestamptz)
  RETURNS TABLE (result text, old_email text, new_email text, wedding_ids uuid[],
                 revoked_invitations jsonb, cancel_expires_at timestamptz)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_request record;
    v_user record;
    v_old public.citext;
    v_weddings uuid[];
    v_contacts uuid[];
    v_repointed uuid[] := '{}';
    v_revoked jsonb := '[]';
    v_invitation record;
    v_staff record;
    v_until timestamptz := p_now + interval '7 days';
    v_result text;
  BEGIN
    SELECT r.new_email INTO v_request FROM public.email_change_requests r
    WHERE r.id = p_request AND r.user_id = p_user AND r.consumed_at IS NULL
      AND r.invalidated_at IS NULL AND r.expires_at > p_now;
    IF v_request.new_email IS NULL THEN
      RETURN QUERY SELECT 'expired'::text, NULL::text, NULL::text, NULL::uuid[], NULL::jsonb,
        NULL::timestamptz; RETURN;
    END IF;
    SELECT u.email INTO v_old FROM public.users u WHERE u.id = p_user;
    -- Os dois endereços travados em ordem: o login de um deles espera a troca.
    PERFORM public.lock_login_email(e.email::public.citext)
    FROM (SELECT lower(v_old::text) AS email
          UNION SELECT lower(v_request.new_email::text)) e
    ORDER BY e.email;
    -- Os casamentos em que é pessoa dona, em ordem de id, e depois a conta.
    SELECT coalesce(array_agg(w.id), '{}') INTO v_weddings FROM (
      SELECT w.id FROM public.weddings w
      WHERE w.status <> 'purged' AND w.id IN (
        SELECT m.wedding_id FROM public.memberships m
        WHERE m.user_id = p_user AND m.role = 'owner' AND m.removed_at IS NULL)
      ORDER BY w.id FOR UPDATE) w;
    SELECT u.email, u.status, u.platform_role INTO v_user
    FROM public.users u WHERE u.id = p_user FOR UPDATE;

    v_result := CASE
      WHEN v_user.status <> 'active' OR v_user.platform_role <> 'none' THEN 'not_allowed'
      -- Outra troca (a do suporte) chegou antes: o pedido já não vale.
      WHEN v_user.email <> v_old THEN 'expired'
      WHEN EXISTS (SELECT 1 FROM public.email_changes c
                   WHERE c.user_id = p_user AND c.changed_at > p_now - interval '7 days')
        THEN 'too_soon'
      WHEN EXISTS (SELECT 1 FROM public.users u
                   WHERE u.email = v_request.new_email AND u.id <> p_user)
        OR public.email_is_reserved(v_request.new_email, p_now, NULL)
        THEN 'email_taken'
      ELSE 'ok' END;
    IF v_result <> 'ok' THEN
      RETURN QUERY SELECT v_result, NULL::text, NULL::text, NULL::uuid[], NULL::jsonb,
        NULL::timestamptz; RETURN;
    END IF;

    UPDATE public.email_change_requests SET consumed_at = p_now WHERE id = p_request;
    UPDATE public.users
    SET email = v_request.new_email, access_email_changed_at = p_now, updated_at = now()
    WHERE id = p_user;
    -- Fica só a sessão que confirmou (RN02; 484(1)).
    UPDATE public.sessions SET revoked_at = p_now
    WHERE user_id = p_user AND id <> p_session AND revoked_at IS NULL;
    DELETE FROM public.auth_identities WHERE user_id = p_user;

    -- RN05: o convite que a própria pessoa criou segue para o endereço novo; o
    -- que outra pessoa mandou ao antigo é revogado.
    FOR v_invitation IN
      SELECT i.id, i.wedding_id, i.invited_by_user_id, i.expires_at
      FROM public.access_invitations i
      WHERE i.email = v_old AND i.accepted_at IS NULL AND i.declined_at IS NULL
        AND i.revoked_at IS NULL AND i.superseded_at IS NULL
      ORDER BY i.id FOR UPDATE
    LOOP
      IF v_invitation.invited_by_user_id = p_user AND NOT EXISTS (
           SELECT 1 FROM public.access_invitations o
           WHERE o.wedding_id = v_invitation.wedding_id AND o.email = v_request.new_email
             AND o.accepted_at IS NULL AND o.declined_at IS NULL AND o.revoked_at IS NULL
             AND o.superseded_at IS NULL) THEN
        UPDATE public.access_invitations SET email = v_request.new_email
        WHERE id = v_invitation.id;
        v_repointed := v_repointed || v_invitation.id;
      ELSE
        UPDATE public.access_invitations SET revoked_at = p_now, token_encrypted = NULL
        WHERE id = v_invitation.id;
        -- O vencido não volta a valer: sai sem aviso.
        IF v_invitation.invited_by_user_id <> p_user AND v_invitation.expires_at > p_now THEN
          v_revoked := v_revoked || jsonb_build_object(
            'invitationId', v_invitation.id, 'weddingId', v_invitation.wedding_id,
            'invitedByUserId', v_invitation.invited_by_user_id);
        END IF;
      END IF;
    END LOOP;

    -- RN05: o convite da equipe do evento ao endereço antigo também cai, senão quem
    -- tem a caixa antiga entraria como equipe quando a reserva acabasse. Removido
    -- sem motivo, como à mão; quem convidou é avisado, salvo a própria pessoa.
    FOR v_staff IN
      SELECT s.id, s.wedding_id, s.granted_by_user_id, s.expires_at
      FROM public.event_staff_accesses s
      WHERE s.email = v_old AND s.status = 'pending' AND s.revoked_at IS NULL
      ORDER BY s.id FOR UPDATE
    LOOP
      UPDATE public.event_staff_accesses SET revoked_at = p_now, updated_at = p_now
      WHERE id = v_staff.id;
      IF v_staff.granted_by_user_id IS NOT NULL AND v_staff.granted_by_user_id <> p_user
         AND v_staff.expires_at > p_now THEN
        v_revoked := v_revoked || jsonb_build_object(
          'invitationId', v_staff.id, 'weddingId', v_staff.wedding_id,
          'invitedByUserId', v_staff.granted_by_user_id);
      END IF;
    END LOOP;

    -- RN06: o contato do casal só se for o endereço antigo.
    WITH contacts AS (
      UPDATE public.weddings SET contact_email = v_request.new_email, updated_at = now()
      WHERE id = ANY (v_weddings) AND contact_email = v_old
      RETURNING id)
    SELECT coalesce(array_agg(id), '{}') INTO v_contacts FROM contacts;

    INSERT INTO public.email_changes
      (id, created_at, user_id, old_email, new_email, cancel_token_hash, changed_at,
       cancel_expires_at, repointed_wedding_ids, repointed_invitation_ids)
    VALUES (p_id, p_now, p_user, v_old, v_request.new_email, p_token_hash, p_now, v_until,
            v_contacts, v_repointed);
    RETURN QUERY SELECT 'ok'::text, v_old::text, v_request.new_email::text, v_weddings,
      v_revoked, v_until;
  END
  $$;

-- O Cancelar pelo e-mail antigo, sem login (RN03; 484(1), (2) e (11)). Devolve o
-- endereço de antes da troca própria, mesmo que o Admin o tenha trocado depois.
-- Resultado: ok · used · expired (também o token desconhecido) · unavailable (o
-- endereço antigo está ocupado: nada muda, o token segue valendo).
CREATE FUNCTION cancel_email_change(p_token_hash text, p_now timestamptz, p_alert_id uuid)
  RETURNS TABLE (result text, user_id uuid, old_email text, wedding_keys jsonb,
                 referrer_key_canceled boolean, payout_held_id uuid)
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
  BEGIN
    SELECT c.* INTO v_change FROM public.email_changes c
    WHERE c.cancel_token_hash = p_token_hash;
    IF v_change.id IS NULL THEN
      RETURN QUERY SELECT 'expired'::text, NULL::uuid, NULL::text, NULL::jsonb, false,
        NULL::uuid; RETURN;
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
        NULL::uuid; RETURN;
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

    UPDATE public.email_changes SET canceled_at = p_now WHERE id = v_change.id;
    INSERT INTO public.alerts (id, created_at, type, status, entity_type, entity_id, data)
    VALUES (p_alert_id, p_now, 'email_change_canceled', 'open', 'user', v_change.user_id::text,
            jsonb_build_object(
              'changedAt', v_change.changed_at,
              'pixKeysCanceled',
                jsonb_array_length(v_keys) + CASE WHEN v_referrer_key THEN 1 ELSE 0 END,
              'deletionCanceled', false,
              'payoutHeldId', v_payout,
              'adminChangeReverted', v_current <> v_change.new_email))
    ON CONFLICT (type, entity_type, entity_id) WHERE status = 'open'
    DO UPDATE SET data = EXCLUDED.data;
    RETURN QUERY SELECT 'ok'::text, v_change.user_id, v_change.old_email::text, v_keys,
      v_referrer_key, v_payout;
  END
  $$;

-- O aviso do Dashboard (RN06): o contato reapontado, para as outras pessoas donas
-- e o Ver como o casal; nada para quem trocou. Só o endereço novo e as datas.
CREATE FUNCTION wedding_contact_email_change(p_wedding uuid, p_now timestamptz)
  RETURNS TABLE (email text, changed_at timestamptz, until timestamptz)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT c.new_email::text, c.changed_at, c.cancel_expires_at
    FROM public.email_changes c
    JOIN public.weddings w ON w.id = p_wedding AND w.contact_email = c.new_email
    WHERE p_wedding = ANY (c.repointed_wedding_ids)
      AND c.canceled_at IS NULL AND c.cancel_expires_at > p_now
      AND c.user_id IS DISTINCT FROM public.current_user_id()
      AND (p_wedding IN (SELECT public.owned_wedding_ids())
           OR EXISTS (
                SELECT 1 FROM public.support_sessions s
                WHERE s.id = NULLIF(current_setting('app.support_session_id', true), '')::uuid
                  AND s.wedding_id = p_wedding AND s.ended_at IS NULL))
    ORDER BY c.changed_at DESC
    LIMIT 1
  $$;

-- A chave pedida com um Cancelar valendo nasce marcada, para a tela avisar antes
-- da confirmação. A mudança de nome ou cidade mantém a chave e não espera.
CREATE FUNCTION mark_pix_key_after_email_change() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NEW.kind <> 'holder'
       AND public.email_change_cancel_until(NEW.requested_by_user_id, NEW.created_at)
           IS NOT NULL THEN
      NEW.activation_cause := 'email_change';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE FUNCTION mark_referrer_pix_key_after_email_change() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF public.email_change_cancel_until(
         (SELECT r.user_id FROM public.referrers r WHERE r.id = NEW.referrer_id),
         NEW.created_at) IS NOT NULL THEN
      NEW.activation_cause := 'email_change';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER trg_pix_keys_email_change BEFORE INSERT ON "pix_keys"
  FOR EACH ROW EXECUTE FUNCTION mark_pix_key_after_email_change();
CREATE TRIGGER trg_referrer_pix_keys_email_change BEFORE INSERT ON "referrer_pix_keys"
  FOR EACH ROW EXECUTE FUNCTION mark_referrer_pix_key_after_email_change();

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'email_change_cancel_until(uuid, timestamptz)',
    'email_is_reserved(citext, timestamptz, uuid)',
    'lock_login_email(citext)',
    'create_email_change_request(uuid, uuid, citext, text, timestamptz, timestamptz)',
    'fail_email_change_attempt(uuid, integer, timestamptz)',
    'apply_own_email_change(uuid, uuid, uuid, uuid, text, timestamptz)',
    'cancel_email_change(text, timestamptz, uuid)',
    'wedding_contact_email_change(uuid, timestamptz)',
    'mark_pix_key_after_email_change()',
    'mark_referrer_pix_key_after_email_change()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO kore_rls', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION email_is_reserved(citext, timestamptz, uuid)
  TO kore_app, kore_backoffice;
GRANT EXECUTE ON FUNCTION lock_login_email(citext) TO kore_app, kore_backoffice;
GRANT EXECUTE ON FUNCTION
  create_email_change_request(uuid, uuid, citext, text, timestamptz, timestamptz),
  fail_email_change_attempt(uuid, integer, timestamptz),
  apply_own_email_change(uuid, uuid, uuid, uuid, text, timestamptz),
  cancel_email_change(text, timestamptz, uuid)
  TO kore_backoffice;
GRANT EXECUTE ON FUNCTION wedding_contact_email_change(uuid, timestamptz)
  TO kore_app, kore_support;

-- As funções da chave Pix que mudam (as definições anteriores, com a janela do
-- Cancelar e a retenção que espera o Admin). O dono e os GRANTs continuam.
CREATE OR REPLACE FUNCTION activate_due_pix_key(p_wedding uuid, p_now timestamptz, p_alert_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_key record;
  BEGIN
    PERFORM 1 FROM public.weddings WHERE id = p_wedding FOR UPDATE;
    SELECT k.id, k.key_hash, k.kind INTO v_key FROM public.pix_keys k
    WHERE k.wedding_id = p_wedding AND k.status = 'pending_activation' AND k.active_from <= p_now;
    IF v_key.id IS NULL THEN RETURN false; END IF;
    UPDATE public.pix_keys
    SET status = 'replaced', replaced_at = p_now, updated_at = now()
    WHERE wedding_id = p_wedding AND status = 'active';
    UPDATE public.pix_keys SET status = 'active', updated_at = now() WHERE id = v_key.id;
    UPDATE public.pix_key_cancel_tokens SET used_at = p_now
    WHERE wedding_id = p_wedding AND pix_key_id = v_key.id AND used_at IS NULL;
    -- A primeira chave que esperou o Cancelar vencer passa a valer só agora.
    IF v_key.kind = 'first' THEN
      UPDATE public.wedding_stats SET pix_key_activated_at = p_now
      WHERE wedding_id = p_wedding AND pix_key_activated_at IS NULL;
    END IF;
    PERFORM public.open_shared_pix_key_alert(p_wedding, v_key.key_hash, p_now, p_alert_id);
    RETURN true;
  END
  $$;

CREATE OR REPLACE FUNCTION confirm_wedding_pix_key(p_wedding uuid, p_token_hash text, p_now timestamptz,
                                        p_alert_id uuid)
  RETURNS TABLE (result text, key_id uuid, kind pix_key_kind, status pix_key_status,
                 active_from timestamptz, key_masked text, holder_name text, city text,
                 first_activation boolean, available_at timestamptz, cause text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid := public.current_user_id();
    v_wedding record;
    v_key record;
    v_lock record;
    v_status public.pix_key_status;
    v_from timestamptz;
    v_first boolean := false;
    v_changes integer;
    v_window timestamptz;
    v_cause text;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.owned_wedding_ids() o WHERE o = p_wedding) THEN
      RETURN QUERY SELECT 'not_owner'::text, NULL::uuid, NULL::pix_key_kind, NULL::pix_key_status,
        NULL::timestamptz, NULL::text, NULL::text, NULL::text, false, NULL::timestamptz,
        NULL::text; RETURN;
    END IF;
    SELECT w.blocked_at, w.deletion_scheduled_for INTO v_wedding
    FROM public.weddings w WHERE w.id = p_wedding FOR UPDATE;
    IF v_wedding.blocked_at IS NOT NULL OR v_wedding.deletion_scheduled_for IS NOT NULL THEN
      RETURN QUERY SELECT
        CASE WHEN v_wedding.blocked_at IS NOT NULL THEN 'blocked' ELSE 'deletion_scheduled' END,
        NULL::uuid, NULL::pix_key_kind, NULL::pix_key_status, NULL::timestamptz, NULL::text,
        NULL::text, NULL::text, false, NULL::timestamptz, NULL::text; RETURN;
    END IF;
    PERFORM public.activate_due_pix_key(p_wedding, p_now, p_alert_id);
    SELECT k.id, k.kind, k.key_hash, k.key_masked, k.holder_name, k.city, k.confirm_expires_at
    INTO v_key FROM public.pix_keys k
    WHERE k.wedding_id = p_wedding AND k.status = 'pending_confirmation'
      AND k.confirm_token_hash = p_token_hash AND k.requested_by_user_id = v_user;
    IF v_key.id IS NULL OR v_key.confirm_expires_at <= p_now THEN
      RETURN QUERY SELECT CASE WHEN v_key.id IS NULL THEN 'not_found' ELSE 'expired' END,
        NULL::uuid, NULL::pix_key_kind, NULL::pix_key_status, NULL::timestamptz, NULL::text,
        NULL::text, NULL::text, false, NULL::timestamptz, NULL::text; RETURN;
    END IF;
    SELECT l.available_at, l.cause INTO v_lock
    FROM public.pix_key_access_lock(p_wedding, p_now, v_key.kind <> 'first') l;
    IF v_lock.available_at IS NOT NULL THEN
      RETURN QUERY SELECT 'recent_access_change'::text, NULL::uuid, v_key.kind,
        NULL::pix_key_status, NULL::timestamptz, NULL::text, NULL::text, NULL::text, false,
        v_lock.available_at, v_lock.cause; RETURN;
    END IF;

    v_from := CASE WHEN v_key.kind = 'change' THEN p_now + interval '48 hours' ELSE p_now END;
    -- Com um Cancelar valendo, a chave de quem trocou o e-mail só vale quando ele
    -- vencer, mesmo a primeira (484(2)).
    IF v_key.kind <> 'holder' THEN
      v_window := public.email_change_cancel_until(v_user, p_now);
      IF v_window > v_from THEN
        v_from := v_window;
        v_cause := 'email_change';
      END IF;
    END IF;
    v_status := CASE WHEN v_from > p_now THEN 'pending_activation' ELSE 'active' END;
    IF v_key.kind = 'holder' THEN
      UPDATE public.pix_keys
      SET status = 'replaced', replaced_at = p_now, updated_at = now()
      WHERE wedding_id = p_wedding AND status = 'active';
    END IF;
    UPDATE public.pix_keys
    SET status = v_status, confirmed_at = p_now, active_from = v_from, confirm_token_hash = NULL,
        activation_cause = v_cause, updated_at = now()
    WHERE id = v_key.id;
    IF v_status = 'active' THEN
      -- Deixou de estar pendente: os links de cancelar morrem (RN10).
      UPDATE public.pix_key_cancel_tokens SET used_at = p_now
      WHERE wedding_id = p_wedding AND pix_key_id = v_key.id AND used_at IS NULL;
    END IF;
    IF v_key.kind = 'first' AND v_status = 'active' THEN
      UPDATE public.wedding_stats SET pix_key_activated_at = p_now
      WHERE wedding_id = p_wedding AND pix_key_activated_at IS NULL;
      v_first := FOUND;
      PERFORM public.open_shared_pix_key_alert(p_wedding, v_key.key_hash, p_now, p_alert_id);
    ELSIF v_key.kind = 'change' THEN
      -- As trocas confirmadas em 24 h, mesmo as canceladas depois (RN13).
      SELECT count(*) INTO v_changes FROM public.pix_keys k
      WHERE k.wedding_id = p_wedding AND k.confirmed_at > p_now - interval '24 hours'
        AND k.kind = 'change';
      IF v_changes >= 3 THEN
        INSERT INTO public.alerts (id, created_at, type, status, wedding_id, entity_type,
                                   entity_id, data)
        VALUES (p_alert_id, p_now, 'pix_key_churn', 'open', p_wedding, 'wedding',
                p_wedding::text, jsonb_build_object('changes', v_changes))
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
    RETURN QUERY SELECT 'ok'::text, v_key.id, v_key.kind, v_status, v_from, v_key.key_masked,
      v_key.holder_name, v_key.city, v_first, NULL::timestamptz, v_cause;
  END
  $$;

CREATE OR REPLACE FUNCTION activate_due_referrer_pix_keys(p_now timestamptz, p_referrer uuid DEFAULT NULL)
  RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_key record;
    v_count integer := 0;
  BEGIN
    FOR v_key IN
      SELECT k.id, k.referrer_id FROM public.referrer_pix_keys k
      WHERE k.status = 'pending_activation' AND k.active_from <= p_now
        AND (p_referrer IS NULL OR k.referrer_id = p_referrer)
      ORDER BY k.referrer_id
    LOOP
      PERFORM 1 FROM public.referrers WHERE id = v_key.referrer_id FOR UPDATE;
      UPDATE public.referrer_pix_keys
      SET status = 'replaced', replaced_at = p_now, updated_at = now()
      WHERE referrer_id = v_key.referrer_id AND status = 'active';
      UPDATE public.referrer_pix_keys
      SET status = 'active', updated_at = now()
      WHERE id = v_key.id AND status = 'pending_activation';
      UPDATE public.payouts
      SET status = 'requested', hold_reason = NULL, updated_at = now()
      WHERE referrer_id = v_key.referrer_id AND status = 'held' AND hold_reason = 'pix_key_change'
        AND NOT manual_hold;
      v_count := v_count + 1;
    END LOOP;
    RETURN v_count;
  END
  $$;

CREATE OR REPLACE FUNCTION confirm_referrer_pix_key(p_token_hash text, p_now timestamptz, p_alert_id uuid)
  RETURNS TABLE (result text, key_id uuid, active_from timestamptz, key_masked text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_referrer uuid := public.current_referrer_id();
    v_key record;
    v_first boolean;
    v_from timestamptz;
    v_changes integer;
    v_window timestamptz;
    v_cause text;
  BEGIN
    IF v_referrer IS NULL THEN
      RETURN QUERY SELECT 'no_referrer'::text, NULL::uuid, NULL::timestamptz, NULL::text; RETURN;
    END IF;
    PERFORM 1 FROM public.referrers WHERE id = v_referrer FOR UPDATE;
    PERFORM public.activate_due_referrer_pix_keys(p_now, v_referrer);
    SELECT k.id, k.key_masked, k.confirm_expires_at INTO v_key FROM public.referrer_pix_keys k
    WHERE k.referrer_id = v_referrer AND k.status = 'pending_confirmation'
      AND k.confirm_token_hash = p_token_hash
    FOR UPDATE;
    IF v_key.id IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::timestamptz, NULL::text; RETURN;
    END IF;
    IF v_key.confirm_expires_at <= p_now THEN
      RETURN QUERY SELECT 'expired'::text, v_key.id, NULL::timestamptz, v_key.key_masked; RETURN;
    END IF;
    v_first := NOT EXISTS (SELECT 1 FROM public.referrer_pix_keys
                           WHERE referrer_id = v_referrer AND status = 'active');
    v_from := CASE WHEN v_first THEN p_now ELSE p_now + interval '48 hours' END;
    -- Com um Cancelar valendo, só quando ele vencer, mesmo a primeira (484(2)).
    v_window := public.email_change_cancel_until(public.current_user_id(), p_now);
    IF v_window > v_from THEN
      v_from := v_window;
      v_cause := 'email_change';
    END IF;
    UPDATE public.referrer_pix_keys
    SET status = CASE WHEN v_from > p_now THEN 'pending_activation'::pix_key_status
                      ELSE 'active'::pix_key_status END,
        confirmed_at = p_now, active_from = v_from, confirm_token_hash = NULL,
        activation_cause = v_cause, updated_at = now()
    WHERE id = v_key.id;
    IF NOT v_first THEN
      UPDATE public.payouts
      SET status = 'held', hold_reason = 'pix_key_change', updated_at = now()
      WHERE referrer_id = v_referrer AND status = 'requested';
      -- As trocas confirmadas (não a primeira chave, que vale na confirmação).
      SELECT count(*) INTO v_changes FROM public.referrer_pix_keys
      WHERE referrer_id = v_referrer AND confirmed_at > p_now - interval '24 hours'
        AND active_from > confirmed_at;
      IF v_changes >= 3 THEN
        INSERT INTO public.alerts (id, created_at, type, status, entity_type, entity_id, data)
        VALUES (p_alert_id, p_now, 'pix_key_churn', 'open', 'referrer', v_referrer::text,
                jsonb_build_object('changes', v_changes))
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
    RETURN QUERY SELECT CASE WHEN v_from > p_now THEN 'pending_activation' ELSE 'active' END,
      v_key.id, v_from, v_key.key_masked;
  END
  $$;

CREATE OR REPLACE FUNCTION cancel_referrer_pix_key(p_id uuid, p_now timestamptz)
  RETURNS TABLE (result text, was_change boolean, key_masked text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_referrer uuid := public.current_referrer_id();
    v_key record;
  BEGIN
    IF v_referrer IS NULL THEN
      RETURN QUERY SELECT 'no_referrer'::text, false, NULL::text; RETURN;
    END IF;
    PERFORM 1 FROM public.referrers WHERE id = v_referrer FOR UPDATE;
    PERFORM public.activate_due_referrer_pix_keys(p_now, v_referrer);
    SELECT k.id, k.key_masked INTO v_key FROM public.referrer_pix_keys k
    WHERE k.id = p_id AND k.referrer_id = v_referrer
      AND k.status IN ('pending_confirmation', 'pending_activation')
    FOR UPDATE;
    IF v_key.id IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, false, NULL::text; RETURN;
    END IF;
    UPDATE public.referrer_pix_keys
    SET status = 'canceled', canceled_at = p_now, confirm_token_hash = NULL, updated_at = now()
    WHERE id = v_key.id;
    UPDATE public.payouts
    SET status = 'requested', hold_reason = NULL, updated_at = now()
    WHERE referrer_id = v_referrer AND status = 'held' AND hold_reason = 'pix_key_change'
      AND NOT manual_hold;
    RETURN QUERY SELECT 'ok'::text,
      EXISTS (SELECT 1 FROM public.referrer_pix_keys
              WHERE referrer_id = v_referrer AND status = 'active'),
      v_key.key_masked;
  END
  $$;

-- Palavras reservadas das telas da conta (Conta RN01 e RN03; Dados básicos RN07):
-- a migration não muda endereço nenhum; só avisa no log da migration.
DO $$
DECLARE
  w record;
BEGIN
  FOR w IN
    SELECT "id", "slug" FROM "weddings"
    WHERE lower("slug"::text) IN ('conta', 'cancelar-troca-email')
  LOOP
    RAISE WARNING 'Slug reservado em uso: % (casamento %)', w.slug, w.id;
  END LOOP;
END
$$;
