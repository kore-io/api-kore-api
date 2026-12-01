-- O estado da chave Pix para o Dashboard (card 78, PR 7; Dashboard RN02, RN03 e
-- RN05): sem a chave nem o titular, para qualquer vínculo e para o Ver como o
-- casal. `active`: há chave em vigor; `awaiting_confirmation`: sem chave em
-- vigor, a primeira espera o link; `none`: nem uma nem outra.
CREATE FUNCTION wedding_pix_key_state(p_wedding uuid, p_now timestamptz) RETURNS text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT CASE
      WHEN EXISTS (
        SELECT 1 FROM public.pix_keys k
        WHERE k.wedding_id = p_wedding
          AND (k.status = 'active'
               OR (k.status = 'pending_activation' AND k.active_from <= p_now)))
        THEN 'active'
      WHEN EXISTS (
        SELECT 1 FROM public.pix_keys k
        WHERE k.wedding_id = p_wedding AND k.status = 'pending_confirmation'
          AND k.confirm_expires_at > p_now)
        THEN 'awaiting_confirmation'
      ELSE 'none' END
    WHERE p_wedding IN (SELECT public.active_wedding_ids())
       OR EXISTS (
            SELECT 1 FROM public.support_sessions s
            WHERE s.id = NULLIF(current_setting('app.support_session_id', true), '')::uuid
              AND s.wedding_id = p_wedding AND s.ended_at IS NULL)
  $$;

ALTER FUNCTION wedding_pix_key_state(uuid, timestamptz) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION wedding_pix_key_state(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wedding_pix_key_state(uuid, timestamptz) TO kore_app, kore_support;
