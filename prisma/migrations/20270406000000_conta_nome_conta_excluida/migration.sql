-- Conta RN11 (decisões 484 e 485; C15): a marca "conta excluída" sai do status, nunca do
-- nome vazio. As leituras por função ganham o campo; nada disto é chamado pelo site do
-- convidado.

-- Quais contas do casamento da sessão (vínculos ativos ou não) foram excluídas. O suporte
-- não lê users.status (decisão 69): pela função ele sabe só isto, e só deste casamento.
CREATE FUNCTION wedding_deleted_accounts() RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.id FROM public.users u
    WHERE u.status = 'deleted'
      AND u.id IN (SELECT m.user_id FROM public.memberships m
                   WHERE m.wedding_id = public.current_wedding_id())
  $$;
ALTER FUNCTION wedding_deleted_accounts() OWNER TO kore_rls;
REVOKE ALL ON FUNCTION wedding_deleted_accounts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wedding_deleted_accounts() TO kore_app, kore_support;

DROP FUNCTION event_day_checked_in_names(uuid);
CREATE FUNCTION event_day_checked_in_names(p_wedding uuid)
  RETURNS TABLE (user_id uuid, name text, account_deleted boolean)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.id, u.name, u.status = 'deleted'
    FROM public.users u
    WHERE u.id IN (SELECT g.checked_in_by_user_id FROM public.guests g
                   WHERE g.wedding_id = p_wedding AND g.deleted_at IS NULL)
      AND public.event_day_caller_has(p_wedding, true)
  $$;
ALTER FUNCTION event_day_checked_in_names(uuid) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION event_day_checked_in_names(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION event_day_checked_in_names(uuid)
  TO kore_app, kore_event_staff, kore_support;

DROP FUNCTION event_staff_names(uuid);
CREATE FUNCTION event_staff_names(p_wedding uuid)
  RETURNS TABLE (access_id uuid, name text, granted_by_name text, granted_by_deleted boolean)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT a.id, u.name, g.name, coalesce(g.status = 'deleted', false)
    FROM public.event_staff_accesses a
    LEFT JOIN public.users u ON u.id = a.user_id
    LEFT JOIN public.users g ON g.id = a.granted_by_user_id
    WHERE a.wedding_id = p_wedding AND public.event_day_caller_has(p_wedding, false)
  $$;
ALTER FUNCTION event_staff_names(uuid) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION event_staff_names(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION event_staff_names(uuid) TO kore_app, kore_support;

-- O convite de acesso e o da equipe: quem convidou pode ter saído com o convite aberto.
CREATE OR REPLACE FUNCTION access_invitation_by_token(p_token_hash text) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'id', i.id,
      'weddingId', i.wedding_id,
      'kind', i.kind,
      'email', i.email,
      'role', i.role,
      'expiresAt', i.expires_at,
      'acceptedAt', i.accepted_at,
      'declinedAt', i.declined_at,
      'revokedAt', i.revoked_at,
      'supersededAt', i.superseded_at,
      'wedding', jsonb_build_object(
        'status', w.status,
        'eventDate', w.event_date,
        'city', w.city,
        'state', w.state,
        'createdByUserId', w.created_by_user_id,
        'referralSource', w.referral_source,
        -- Casamento bloqueado RN06 (decisão 282(2)): sem o e-mail da recusa.
        'blocked', w.blocked_at IS NOT NULL,
        'partners', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'slot', p.slot, 'displayName', p.display_name,
                       'title', p.title, 'userId', p.user_id) ORDER BY p.slot), '[]'::jsonb)
                     FROM public.partners p WHERE p.wedding_id = w.id),
        'activeOwners', (SELECT count(*) FROM public.memberships m
                         WHERE m.wedding_id = w.id AND m.role = 'owner' AND m.removed_at IS NULL),
        'activeCollaborators', (SELECT count(*) FROM public.memberships m
                                WHERE m.wedding_id = w.id AND m.role = 'collaborator'
                                  AND m.removed_at IS NULL)
      ),
      'inviter', jsonb_build_object(
        'userId', u.id,
        'email', u.email,
        'name', u.name,
        'accountDeleted', u.status = 'deleted',
        'partnerName', (SELECT p.display_name FROM public.partners p
                        WHERE p.wedding_id = w.id AND p.user_id = u.id),
        'referrerKind', ur.kind,
        'creditName', up.credit_name
      ),
      'referrer', CASE WHEN r.id IS NULL THEN NULL ELSE jsonb_build_object(
        'referrerId', r.id,
        'userId', r.user_id,
        'referralCode', r.referral_code,
        'kind', r.kind,
        'status', r.status,
        'accountStatus', ru.status,
        'displayName', CASE WHEN r.kind = 'planner' THEN rp.credit_name ELSE ru.name END,
        'referralDiscountEnabled', r.referral_discount_enabled
      ) END,
      'referralDiscountPercent', (SELECT s.referral_discount_percent FROM public.referral_settings s),
      -- A prévia do aceite mostra a assinatura (Assinatura RN04), pela mesma regra.
      'plannerCredit', public.wedding_planner_credit(w.id)
    )
    FROM public.access_invitations i
    JOIN public.weddings w ON w.id = i.wedding_id
    JOIN public.users u ON u.id = i.invited_by_user_id
    LEFT JOIN public.referrers ur ON ur.user_id = u.id
    LEFT JOIN public.planners up ON up.referrer_id = ur.id
    LEFT JOIN public.referrers r ON r.id = w.referrer_id
    LEFT JOIN public.users ru ON ru.id = r.user_id
    LEFT JOIN public.planners rp ON rp.referrer_id = r.id
    WHERE i.token_hash = p_token_hash
  $$;

CREATE OR REPLACE FUNCTION event_staff_invitation_by_token(p_token_hash text) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'id', a.id,
      'weddingId', a.wedding_id,
      'email', a.email,
      'status', a.status,
      'expiresAt', a.expires_at,
      'revokedAt', a.revoked_at,
      'inviterName', coalesce(
        (SELECT p.display_name FROM public.partners p
         WHERE p.wedding_id = a.wedding_id AND p.user_id = a.granted_by_user_id LIMIT 1),
        (SELECT u.name FROM public.users u WHERE u.id = a.granted_by_user_id)),
      'inviterDeleted', coalesce(
        (SELECT u.status = 'deleted' FROM public.users u WHERE u.id = a.granted_by_user_id), false),
      'eventDate', w.event_date,
      'timezone', w.timezone,
      'city', w.city,
      'state', w.state,
      'partnerNames', (SELECT jsonb_agg(p.display_name ORDER BY p.slot) FROM public.partners p
                       WHERE p.wedding_id = a.wedding_id))
    FROM public.event_staff_accesses a
    JOIN public.weddings w ON w.id = a.wedding_id
    WHERE a.token_hash = p_token_hash AND w.status <> 'purged'
  $$;
