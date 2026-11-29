-- Chave Pix do casal: pedir, confirmar, ler e ativar (card 78, PR 3b-a; Chave
-- Pix do casal RN05 a RN08, RN13, RN16 e RN18; decisões 375, 379, 381, 382 e
-- 383). O kore_app não grava em pix_keys: tudo passa por funções SECURITY
-- DEFINER, que travam o Wedding antes de ler as pessoas donas e as chaves.

GRANT SELECT, INSERT, UPDATE ON "pix_keys", "pix_key_cancel_tokens" TO kore_rls;
GRANT SELECT ON "memberships", "users", "referrer_pix_keys" TO kore_rls;
GRANT SELECT, UPDATE ("pix_key_activated_at") ON "wedding_stats" TO kore_rls;
GRANT INSERT ON "alerts" TO kore_rls;
GRANT EXECUTE ON FUNCTION owned_wedding_ids(), active_wedding_ids(), current_user_id()
  TO kore_rls;
-- O limite de 5 pedidos por hora e o histórico leem por casamento e data
-- (idx_pix_keys_wedding_id_created_at, do PR 2).

-- A trava de 48 h (RN05; 253(2); 381(7), 382(2) e 383(2)): o e-mail de acesso
-- de qualquer pessoa dona trocado pelo suporte e, na troca e no nome ou cidade
-- (p_owner_changes), a entrada de quem chega a um casamento que já tinha pessoa
-- dona e toda saída ou remoção de uma. Sem trava, nenhuma linha. Com as duas,
-- vale a que libera mais tarde.
CREATE FUNCTION pix_key_access_lock(p_wedding uuid, p_now timestamptz, p_owner_changes boolean)
  RETURNS TABLE (available_at timestamptz, cause text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH locks AS (
      SELECT u.access_email_changed_at + interval '48 hours' AS until, 'access_email' AS cause
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      WHERE m.wedding_id = p_wedding AND m.role = 'owner' AND m.removed_at IS NULL
      UNION ALL
      SELECT m.created_at + interval '48 hours', 'owners'
      FROM public.memberships m
      WHERE p_owner_changes AND m.wedding_id = p_wedding AND m.role = 'owner'
        AND EXISTS (SELECT 1 FROM public.memberships o
                    WHERE o.wedding_id = p_wedding AND o.role = 'owner' AND o.id <> m.id
                      AND o.created_at < m.created_at
                      AND (o.removed_at IS NULL OR o.removed_at > m.created_at))
      UNION ALL
      SELECT m.removed_at + interval '48 hours', 'owners'
      FROM public.memberships m
      WHERE p_owner_changes AND m.wedding_id = p_wedding AND m.role = 'owner'
        AND m.removed_at IS NOT NULL)
    SELECT l.until, l.cause FROM locks l
    WHERE l.until > p_now
    ORDER BY l.until DESC, l.cause
    LIMIT 1
  $$;

-- A mesma chave em outra conta (RN13): outro casamento ou a chave de um
-- indicador. O alerta não leva a chave nem o hash; um aberto por casamento.
CREATE FUNCTION open_shared_pix_key_alert(p_wedding uuid, p_hash text, p_now timestamptz,
                                          p_alert_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_data jsonb;
  BEGIN
    SELECT jsonb_build_object('source', 'wedding', 'otherWeddingId', k.wedding_id) INTO v_data
    FROM public.pix_keys k
    WHERE k.key_hash = p_hash AND k.wedding_id <> p_wedding
      AND (k.status = 'active' OR (k.status = 'pending_activation' AND k.active_from <= p_now))
    LIMIT 1;
    IF v_data IS NULL THEN
      SELECT jsonb_build_object('source', 'referrer', 'referrerId', r.referrer_id) INTO v_data
      FROM public.referrer_pix_keys r
      WHERE r.key_hash = p_hash
        AND (r.status = 'active' OR (r.status = 'pending_activation' AND r.active_from <= p_now))
      LIMIT 1;
    END IF;
    IF v_data IS NOT NULL THEN
      INSERT INTO public.alerts (id, created_at, type, status, wedding_id, entity_type,
                                 entity_id, data)
      VALUES (p_alert_id, p_now, 'pix_key_shared', 'open', p_wedding, 'wedding',
              p_wedding::text, v_data)
      ON CONFLICT DO NOTHING;
    END IF;
  END
  $$;

-- A troca confirmada passa a valer 48 h depois (RN07): aqui, a que venceu vira a
-- ativa, a antiga fica substituída e os links de cancelar morrem. Chamada pela
-- rotina do worker e no começo de toda escrita.
CREATE FUNCTION activate_due_pix_key(p_wedding uuid, p_now timestamptz, p_alert_id uuid)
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
    SELECT k.id, k.key_hash INTO v_key FROM public.pix_keys k
    WHERE k.wedding_id = p_wedding AND k.status = 'pending_activation' AND k.active_from <= p_now;
    IF v_key.id IS NULL THEN RETURN false; END IF;
    UPDATE public.pix_keys
    SET status = 'replaced', replaced_at = p_now, updated_at = now()
    WHERE wedding_id = p_wedding AND status = 'active';
    UPDATE public.pix_keys SET status = 'active', updated_at = now() WHERE id = v_key.id;
    UPDATE public.pix_key_cancel_tokens SET used_at = p_now
    WHERE wedding_id = p_wedding AND pix_key_id = v_key.id AND used_at IS NULL;
    PERFORM public.open_shared_pix_key_alert(p_wedding, v_key.key_hash, p_now, p_alert_id);
    RETURN true;
  END
  $$;

-- Pedir a primeira chave, a troca ou a mudança de nome ou cidade (RN06 a RN08).
-- p_holder_only: só o nome e a cidade (a chave é a ativa). Resultado: ok ·
-- not_owner · blocked · deletion_scheduled · not_found · recent_access_change ·
-- rate_limited · change_pending.
CREATE FUNCTION request_wedding_pix_key(
  p_id uuid, p_wedding uuid, p_holder_only boolean, p_key_type pix_key_type, p_encrypted text,
  p_hash text, p_masked text, p_holder text, p_city text, p_token_hash text,
  p_expires_at timestamptz, p_now timestamptz, p_alert_id uuid)
  RETURNS TABLE (result text, kind pix_key_kind, key_masked text, requested_at timestamptz,
                 active_from timestamptz, available_at timestamptz, cause text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid := public.current_user_id();
    v_wedding record;
    v_active record;
    v_pending record;
    v_lock record;
    v_kind public.pix_key_kind;
    v_masked text;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.owned_wedding_ids() o WHERE o = p_wedding) THEN
      RETURN QUERY SELECT 'not_owner'::text, NULL::pix_key_kind, NULL::text, NULL::timestamptz,
        NULL::timestamptz, NULL::timestamptz, NULL::text; RETURN;
    END IF;
    SELECT w.blocked_at, w.deletion_scheduled_for INTO v_wedding
    FROM public.weddings w WHERE w.id = p_wedding FOR UPDATE;
    IF v_wedding.blocked_at IS NOT NULL OR v_wedding.deletion_scheduled_for IS NOT NULL THEN
      RETURN QUERY SELECT
        CASE WHEN v_wedding.blocked_at IS NOT NULL THEN 'blocked' ELSE 'deletion_scheduled' END,
        NULL::pix_key_kind, NULL::text, NULL::timestamptz, NULL::timestamptz, NULL::timestamptz,
        NULL::text; RETURN;
    END IF;
    PERFORM public.activate_due_pix_key(p_wedding, p_now, p_alert_id);
    -- O link vencido sai da pendência como expirado, e os links dele morrem.
    WITH expired AS (
      UPDATE public.pix_keys
      SET status = 'canceled', canceled_at = p_now, cancel_reason = 'expired',
          confirm_token_hash = NULL, updated_at = now()
      WHERE wedding_id = p_wedding AND status = 'pending_confirmation'
        AND confirm_expires_at <= p_now
      RETURNING id)
    UPDATE public.pix_key_cancel_tokens SET used_at = p_now
    WHERE wedding_id = p_wedding AND used_at IS NULL AND pix_key_id IN (SELECT id FROM expired);

    SELECT k.id, k.key_type, k.key_encrypted, k.key_hash, k.key_masked INTO v_active
    FROM public.pix_keys k WHERE k.wedding_id = p_wedding AND k.status = 'active';
    IF p_holder_only AND v_active.id IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::pix_key_kind, NULL::text, NULL::timestamptz,
        NULL::timestamptz, NULL::timestamptz, NULL::text; RETURN;
    END IF;
    -- A mesma chave da ativa é uma mudança de nome ou cidade (RN07).
    v_kind := CASE
      WHEN v_active.id IS NULL THEN 'first'
      WHEN p_holder_only OR v_active.key_hash = p_hash THEN 'holder'
      ELSE 'change' END;

    SELECT l.available_at, l.cause INTO v_lock
    FROM public.pix_key_access_lock(p_wedding, p_now, v_kind <> 'first') l;
    IF v_lock.available_at IS NOT NULL THEN
      RETURN QUERY SELECT 'recent_access_change'::text, v_kind, NULL::text, NULL::timestamptz,
        NULL::timestamptz, v_lock.available_at, v_lock.cause; RETURN;
    END IF;
    -- 5 pedidos por hora por casamento, somando a chave e o nome (RN07): cada um
    -- manda e-mail às duas pessoas.
    IF (SELECT count(*) FROM public.pix_keys k
        WHERE k.wedding_id = p_wedding AND k.created_at > p_now - interval '1 hour') >= 5 THEN
      RETURN QUERY SELECT 'rate_limited'::text, v_kind, NULL::text, NULL::timestamptz,
        NULL::timestamptz, NULL::timestamptz, NULL::text; RETURN;
    END IF;

    -- Quem errou um dígito pede de novo: o pedido da própria pessoa que espera o
    -- link é substituído.
    WITH replaced AS (
      UPDATE public.pix_keys
      SET status = 'canceled', canceled_at = p_now, cancel_reason = 'user',
          canceled_by_user_id = v_user, confirm_token_hash = NULL, updated_at = now()
      WHERE wedding_id = p_wedding AND status = 'pending_confirmation'
        AND requested_by_user_id = v_user
      RETURNING id)
    UPDATE public.pix_key_cancel_tokens SET used_at = p_now
    WHERE wedding_id = p_wedding AND used_at IS NULL AND pix_key_id IN (SELECT id FROM replaced);

    SELECT k.created_at, k.active_from INTO v_pending FROM public.pix_keys k
    WHERE k.wedding_id = p_wedding
      AND k.status IN ('pending_confirmation', 'pending_activation');
    IF v_pending.created_at IS NOT NULL THEN
      RETURN QUERY SELECT 'change_pending'::text, v_kind, NULL::text, v_pending.created_at,
        v_pending.active_from, NULL::timestamptz, NULL::text; RETURN;
    END IF;

    -- A mudança de nome copia a chave cifrada, o hash e a máscara da ativa (RN08).
    v_masked := CASE WHEN v_kind = 'holder' THEN v_active.key_masked ELSE p_masked END;
    INSERT INTO public.pix_keys
      (id, created_at, updated_at, wedding_id, key_type, kind, key_encrypted, key_hash,
       key_masked, holder_name, city, status, requested_by_user_id, confirm_token_hash,
       confirm_expires_at)
    VALUES
      (p_id, p_now, now(), p_wedding,
       CASE WHEN v_kind = 'holder' THEN v_active.key_type ELSE p_key_type END, v_kind,
       CASE WHEN v_kind = 'holder' THEN v_active.key_encrypted ELSE p_encrypted END,
       CASE WHEN v_kind = 'holder' THEN v_active.key_hash ELSE p_hash END,
       v_masked, p_holder, p_city, 'pending_confirmation', v_user, p_token_hash, p_expires_at);
    RETURN QUERY SELECT 'ok'::text, v_kind, v_masked, p_now, NULL::timestamptz,
      NULL::timestamptz, NULL::text;
  END
  $$;

-- A confirmação pelo link, na sessão de quem pediu (RN06 a RN08). A primeira
-- chave e o nome ou cidade valem na hora; a troca, 48 h depois. Resultado: ok ·
-- not_owner · blocked · deletion_scheduled · not_found · expired ·
-- recent_access_change. first_activation: a primeira chave do casamento passou a
-- valer agora, uma vez só (o evento chave_pix_ativa, RN18).
CREATE FUNCTION confirm_wedding_pix_key(p_wedding uuid, p_token_hash text, p_now timestamptz,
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

    v_status := CASE WHEN v_key.kind = 'change' THEN 'pending_activation' ELSE 'active' END;
    v_from := CASE WHEN v_key.kind = 'change' THEN p_now + interval '48 hours' ELSE p_now END;
    IF v_key.kind = 'holder' THEN
      UPDATE public.pix_keys
      SET status = 'replaced', replaced_at = p_now, updated_at = now()
      WHERE wedding_id = p_wedding AND status = 'active';
    END IF;
    UPDATE public.pix_keys
    SET status = v_status, confirmed_at = p_now, active_from = v_from, confirm_token_hash = NULL,
        updated_at = now()
    WHERE id = v_key.id;
    IF v_status = 'active' THEN
      -- Deixou de estar pendente: os links de cancelar morrem (RN10).
      UPDATE public.pix_key_cancel_tokens SET used_at = p_now
      WHERE wedding_id = p_wedding AND pix_key_id = v_key.id AND used_at IS NULL;
    END IF;
    IF v_key.kind = 'first' THEN
      UPDATE public.wedding_stats SET pix_key_activated_at = p_now
      WHERE wedding_id = p_wedding AND pix_key_activated_at IS NULL;
      v_first := FOUND;
      PERFORM public.open_shared_pix_key_alert(p_wedding, v_key.key_hash, p_now, p_alert_id);
    ELSIF v_key.kind = 'change' THEN
      -- As trocas confirmadas em 24 h, mesmo as canceladas depois (RN13).
      SELECT count(*) INTO v_changes FROM public.pix_keys k
      WHERE k.wedding_id = p_wedding AND k.confirmed_at > p_now - interval '24 hours'
        AND k.active_from > k.confirmed_at;
      IF v_changes >= 3 THEN
        INSERT INTO public.alerts (id, created_at, type, status, wedding_id, entity_type,
                                   entity_id, data)
        VALUES (p_alert_id, p_now, 'pix_key_churn', 'open', p_wedding, 'wedding',
                p_wedding::text, jsonb_build_object('changes', v_changes))
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
    RETURN QUERY SELECT 'ok'::text, v_key.id, v_key.kind, v_status, v_from, v_key.key_masked,
      v_key.holder_name, v_key.city, v_first, NULL::timestamptz, NULL::text;
  END
  $$;

-- Um link de cancelar por e-mail e por pessoa dona (RN10), na transação que fez
-- o pedido ou a confirmação. Só o hash.
CREATE FUNCTION add_pix_key_cancel_token(p_id uuid, p_wedding uuid, p_pix_key uuid,
                                         p_user uuid, p_token_hash text, p_now timestamptz)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.owned_wedding_ids() o WHERE o = p_wedding)
       OR NOT EXISTS (SELECT 1 FROM public.pix_keys k
                      WHERE k.id = p_pix_key AND k.wedding_id = p_wedding
                        AND k.status IN ('pending_confirmation', 'pending_activation'))
       OR NOT EXISTS (SELECT 1 FROM public.memberships m
                      WHERE m.wedding_id = p_wedding AND m.user_id = p_user
                        AND m.role = 'owner' AND m.removed_at IS NULL) THEN
      RAISE EXCEPTION 'pix key cancel token refused' USING ERRCODE = 'insufficient_privilege';
    END IF;
    INSERT INTO public.pix_key_cancel_tokens (id, created_at, wedding_id, pix_key_id, user_id,
                                              token_hash)
    VALUES (p_id, p_now, p_wedding, p_pix_key, p_user, p_token_hash);
  END
  $$;

-- O que quem não é pessoa dona vê (RN01): a chave em vigor, mascarada, e a data
-- da troca confirmada que ainda não vale, sem a chave nova. Pelo relógio de quem
-- chama.
CREATE FUNCTION member_pix_key_view(p_wedding uuid, p_now timestamptz)
  RETURNS TABLE (key_type pix_key_type, key_masked text, holder_name text, city text,
                 active_from timestamptz, change_active_from timestamptz)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT f.key_type, f.key_masked, f.holder_name, f.city, f.active_from,
           (SELECT k.active_from FROM public.pix_keys k
            WHERE k.wedding_id = p_wedding AND k.status = 'pending_activation'
              AND k.active_from > p_now)
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT k.* FROM public.pix_keys k
      WHERE k.wedding_id = p_wedding
        AND (k.status = 'active' OR (k.status = 'pending_activation' AND k.active_from <= p_now))
      ORDER BY (k.status = 'pending_activation') DESC
      LIMIT 1) f ON true
    WHERE p_wedding IN (SELECT public.active_wedding_ids())
  $$;

-- A trava que a tela mostra às pessoas donas (RN05).
CREATE FUNCTION my_pix_key_access_lock(p_wedding uuid, p_now timestamptz,
                                       p_owner_changes boolean)
  RETURNS TABLE (available_at timestamptz, cause text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT l.available_at, l.cause
    FROM public.pix_key_access_lock(p_wedding, p_now, p_owner_changes) l
    WHERE p_wedding IN (SELECT public.owned_wedding_ids())
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'pix_key_access_lock(uuid, timestamptz, boolean)',
    'open_shared_pix_key_alert(uuid, text, timestamptz, uuid)',
    'activate_due_pix_key(uuid, timestamptz, uuid)',
    'request_wedding_pix_key(uuid, uuid, boolean, pix_key_type, text, text, text, text, text, text, timestamptz, timestamptz, uuid)',
    'confirm_wedding_pix_key(uuid, text, timestamptz, uuid)',
    'add_pix_key_cancel_token(uuid, uuid, uuid, uuid, text, timestamptz)',
    'member_pix_key_view(uuid, timestamptz)',
    'my_pix_key_access_lock(uuid, timestamptz, boolean)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO kore_rls', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION
  request_wedding_pix_key(uuid, uuid, boolean, pix_key_type, text, text, text, text, text, text,
                          timestamptz, timestamptz, uuid),
  confirm_wedding_pix_key(uuid, text, timestamptz, uuid),
  add_pix_key_cancel_token(uuid, uuid, uuid, uuid, text, timestamptz),
  member_pix_key_view(uuid, timestamptz),
  my_pix_key_access_lock(uuid, timestamptz, boolean)
  TO kore_app;
-- A rotina do worker (RN07).
GRANT EXECUTE ON FUNCTION activate_due_pix_key(uuid, timestamptz, uuid) TO kore_backoffice;

-- Palavras reservadas das rotas públicas da chave (decisão 381(11); Dados
-- básicos RN07): a migration não muda endereço nenhum; só avisa no log da
-- migration, para o orquestrador decidir caso a caso.
DO $$
DECLARE
  w record;
BEGIN
  FOR w IN
    SELECT "id", "slug" FROM "weddings"
    WHERE lower("slug"::text) IN ('chave-pix', 'cancelar-troca-pix')
  LOOP
    RAISE WARNING 'Slug reservado em uso: % (casamento %)', w.slug, w.id;
  END LOOP;
END
$$;
