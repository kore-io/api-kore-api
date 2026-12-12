-- Exportar os dados da conta (Conta RN20 e RN21). Nenhum arquivo é guardado: o JSON é montado
-- quando o link é aberto, com a sessão da mesma pessoa; aqui fica só o pedido, com o hash do
-- token, as 24 horas e a baixa.
CREATE TABLE "data_export_requests" (
  "id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "user_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "invalidated_at" TIMESTAMPTZ(3),
  CONSTRAINT "data_export_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "uq_data_export_requests_token_hash" ON "data_export_requests" ("token_hash");
CREATE INDEX "idx_data_export_requests_user_id_created_at"
  ON "data_export_requests" ("user_id", "created_at" DESC);
ALTER TABLE "data_export_requests" ADD CONSTRAINT "data_export_requests_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "data_export_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "data_export_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "data_export_requests_own_select" ON "data_export_requests"
  FOR SELECT TO kore_app USING ("user_id" = current_user_id());
-- Só a leitura do próprio, sem o hash; a escrita é das funções.
REVOKE ALL ON "data_export_requests" FROM kore_app, kore_backoffice;
GRANT SELECT ("id", "created_at", "user_id", "expires_at", "invalidated_at")
  ON "data_export_requests" TO kore_app;
GRANT SELECT ON "data_export_requests" TO kore_backoffice;
GRANT SELECT, INSERT, UPDATE ON "data_export_requests" TO kore_rls;

-- O pedido (RN21): na ordem única (a conta), recusa enquanto um Cancelar de troca de e-mail
-- valer (484(3)) ou a exclusão estiver aberta (RN09), limita a 3 por dia e deixa só o último
-- link aberto. Resultado: ok · recent_access_change · scheduled · too_many · not_found.
CREATE FUNCTION request_data_export(p_id uuid, p_user uuid, p_token_hash text,
                                    p_expires_at timestamptz, p_now timestamptz)
  RETURNS TABLE (result text, available_at timestamptz, email text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_email public.citext;
    v_until timestamptz;
    v_ends timestamptz;
    v_recent timestamptz[];
  BEGIN
    SELECT u.email INTO v_email FROM public.users u
    WHERE u.id = p_user AND u.status IN ('active', 'blocked') AND u.email IS NOT NULL
    FOR UPDATE;
    IF v_email IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::timestamptz, NULL::text; RETURN;
    END IF;
    SELECT (r.access_ends_on::timestamp AT TIME ZONE 'America/Sao_Paulo') INTO v_ends
    FROM public.account_deletion_requests r
    WHERE r.user_id = p_user AND r.status IN ('scheduled', 'waiting_lock')
    ORDER BY r.requested_at DESC LIMIT 1;
    IF v_ends IS NOT NULL THEN
      RETURN QUERY SELECT 'scheduled'::text, v_ends, NULL::text; RETURN;
    END IF;
    v_until := public.email_change_cancel_until(p_user, p_now);
    IF v_until IS NOT NULL THEN
      RETURN QUERY SELECT 'recent_access_change'::text, v_until, NULL::text; RETURN;
    END IF;
    SELECT array_agg(x.created_at ORDER BY x.created_at DESC) INTO v_recent FROM (
      SELECT d.created_at FROM public.data_export_requests d
      WHERE d.user_id = p_user AND d.created_at > p_now - interval '24 hours'
      ORDER BY d.created_at DESC LIMIT 3) x;
    IF coalesce(cardinality(v_recent), 0) >= 3 THEN
      RETURN QUERY SELECT 'too_many'::text, v_recent[3] + interval '24 hours', NULL::text;
      RETURN;
    END IF;
    UPDATE public.data_export_requests SET invalidated_at = p_now
    WHERE user_id = p_user AND invalidated_at IS NULL;
    INSERT INTO public.data_export_requests (id, created_at, user_id, token_hash, expires_at)
    VALUES (p_id, p_now, p_user, p_token_hash, p_expires_at);
    RETURN QUERY SELECT 'ok'::text, NULL::timestamptz, v_email::text;
  END
  $$;

-- Abrir o link (RN21): o token só vale na sessão da pessoa que pediu; de outra conta é
-- "não achei", como um token que não existe. ok · expired (vencido ou trocado por outro) ·
-- not_found.
CREATE FUNCTION data_export_open(p_token_hash text, p_user uuid, p_now timestamptz)
  RETURNS text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT coalesce((
      SELECT CASE WHEN d.invalidated_at IS NOT NULL OR d.expires_at <= p_now
                  THEN 'expired' ELSE 'ok' END
      FROM public.data_export_requests d
      WHERE d.token_hash = p_token_hash AND d.user_id = p_user), 'not_found')
  $$;

-- O Cancelar também derruba os links de exportação abertos.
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

DO $$
BEGIN
  ALTER FUNCTION request_data_export(uuid, uuid, text, timestamptz, timestamptz) OWNER TO kore_rls;
  ALTER FUNCTION data_export_open(text, uuid, timestamptz) OWNER TO kore_rls;
END
$$;
REVOKE ALL ON FUNCTION request_data_export(uuid, uuid, text, timestamptz, timestamptz),
  data_export_open(text, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION request_data_export(uuid, uuid, text, timestamptz, timestamptz)
  TO kore_backoffice;
GRANT EXECUTE ON FUNCTION data_export_open(text, uuid, timestamptz) TO kore_app;

-- Palavra reservada da tela do link (Conta RN21): a migration não muda endereço nenhum; só
-- avisa no log da migration.
DO $$
DECLARE
  w record;
BEGIN
  FOR w IN
    SELECT "id", "slug" FROM "weddings" WHERE lower("slug"::text) = 'meus-dados'
  LOOP
    RAISE WARNING 'Slug reservado em uso: % (casamento %)', w.slug, w.id;
  END LOOP;
END
$$;
