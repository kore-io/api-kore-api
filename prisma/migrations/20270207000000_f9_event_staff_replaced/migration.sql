-- O aceite que encerra um acesso anterior da mesma pessoa no casamento grava o
-- motivo, e a aplicação registra no log (Equipe do evento RN13; decisão 467(1)).
ALTER TYPE "event_staff_revoked_reason" ADD VALUE 'replaced_by_new_invite';

-- Muda o retorno: o id aceito e os encerrados, para o log.
DROP FUNCTION accept_event_staff_invitation(text, timestamptz);
CREATE FUNCTION accept_event_staff_invitation(p_token_hash text, p_now timestamptz) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    me uuid := public.current_user_id();
    target record;
    replaced jsonb;
  BEGIN
    SELECT a.id, a.wedding_id INTO target
    FROM public.event_staff_accesses a
    JOIN public.weddings w ON w.id = a.wedding_id
    JOIN public.users u ON u.id = me
    WHERE a.token_hash = p_token_hash AND a.status = 'pending' AND a.revoked_at IS NULL
      AND a.expires_at > p_now AND a.email = u.email
      AND w.status <> 'purged' AND w.blocked_at IS NULL AND w.deletion_scheduled_for IS NULL
    FOR UPDATE OF a;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    WITH ended AS (
      UPDATE public.event_staff_accesses
        SET revoked_at = p_now, revoked_reason = 'replaced_by_new_invite', updated_at = p_now
        WHERE wedding_id = target.wedding_id AND user_id = me AND revoked_at IS NULL
        RETURNING id
    )
    SELECT coalesce(jsonb_agg(id), '[]'::jsonb) INTO replaced FROM ended;
    UPDATE public.event_staff_accesses
      SET status = 'accepted', user_id = me, accepted_at = p_now, updated_at = p_now
      WHERE id = target.id;
    RETURN jsonb_build_object('id', target.id, 'replaced', replaced);
  END
  $$;

GRANT UPDATE ("revoked_reason") ON "event_staff_accesses" TO kore_rls;
ALTER FUNCTION accept_event_staff_invitation(text, timestamptz) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION accept_event_staff_invitation(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accept_event_staff_invitation(text, timestamptz) TO kore_app;
