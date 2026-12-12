-- A escolha de quem vai responder pela assessoria mostra nome e e-mail (decisão 486(3)):
-- pessoas sem nome, ou com o mesmo nome, ficariam iguais. A função segue só para a
-- própria dona (current_user_id()) e só com os membros ativos.
DROP FUNCTION account_deletion_successor_candidates();
CREATE FUNCTION account_deletion_successor_candidates()
  RETURNS TABLE (user_id uuid, name text, email text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT s.user_id, u.name, u.email::text
    FROM public.organization_members o
    JOIN public.organization_members s ON s.organization_id = o.organization_id
    JOIN public.users u ON u.id = s.user_id
    WHERE o.user_id = public.current_user_id() AND o.role = 'owner' AND o.removed_at IS NULL
      AND s.role = 'member' AND s.removed_at IS NULL AND u.status = 'active'
    ORDER BY u.name, s.user_id
  $$;
ALTER FUNCTION account_deletion_successor_candidates() OWNER TO kore_rls;
REVOKE ALL ON FUNCTION account_deletion_successor_candidates() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_deletion_successor_candidates() TO kore_app;
