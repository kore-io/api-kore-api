-- F9, PR 4: o que a própria pessoa precisa saber dos acessos de equipe dela,
-- de casamentos que ela não lê por tabela.

-- Os acessos aceitos e não encerrados de quem pede, para o GET /v1/me (Equipe
-- do evento, Contrato; decisão 407(2)): só o que a tela mostra. O bloqueio e a
-- exclusão agendada saem como um "suspenso", sem o motivo.
CREATE FUNCTION event_staff_my_accesses() RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'weddingId', w.id,
      'eventDate', w.event_date,
      'timezone', w.timezone,
      'city', w.city,
      'state', w.state,
      'suspended', w.blocked_at IS NOT NULL OR w.deletion_scheduled_for IS NOT NULL,
      'partnerNames', (SELECT coalesce(jsonb_agg(p.display_name ORDER BY p.slot), '[]'::jsonb)
                       FROM public.partners p WHERE p.wedding_id = w.id)
    )), '[]'::jsonb)
    FROM public.event_staff_accesses a
    JOIN public.weddings w ON w.id = a.wedding_id
    WHERE a.user_id = public.current_user_id()
      AND a.status = 'accepted' AND a.revoked_at IS NULL AND w.status <> 'purged'
  $$;

-- Para o fim da sessão de quem é só equipe (Equipe do evento RN05; decisão
-- 461), conferido antes de haver transação da requisição: todos os acessos que
-- a pessoa aceitou, inclusive os encerrados. Nulo para quem tem vínculo ou
-- perfil de indicador, ou nunca foi equipe: a regra não vale para eles.
CREATE FUNCTION event_staff_only_history(p_user uuid) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT jsonb_agg(jsonb_build_object(
      'eventDate', w.event_date,
      'timezone', w.timezone,
      'revokedAt', a.revoked_at
    ))
    FROM public.event_staff_accesses a
    JOIN public.weddings w ON w.id = a.wedding_id
    WHERE a.user_id = p_user AND a.accepted_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.memberships m
                      WHERE m.user_id = p_user AND m.removed_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM public.referrers r WHERE r.user_id = p_user)
  $$;

GRANT SELECT ON "memberships", "referrers" TO kore_rls;
ALTER FUNCTION event_staff_my_accesses() OWNER TO kore_rls;
ALTER FUNCTION event_staff_only_history(uuid) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION event_staff_my_accesses(), event_staff_only_history(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION event_staff_my_accesses(), event_staff_only_history(uuid) TO kore_app;
