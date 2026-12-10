-- F9 PR 3: o convite da equipe do evento (Equipe do evento RN03 e RN04).

-- Cada convite e cada reenvio conta nos 20 por dia de quem convida, em todos os
-- casamentos (RN03; decisão 417(4)). O log não é fonte de regra.
CREATE TABLE "event_staff_invite_sends" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "wedding_id" UUID NOT NULL,
    "sender_user_id" UUID NOT NULL,

    CONSTRAINT "event_staff_invite_sends_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "idx_event_staff_invite_sends_sender_user_id_created_at"
  ON "event_staff_invite_sends" ("sender_user_id", "created_at");
CREATE INDEX "idx_event_staff_invite_sends_wedding_id"
  ON "event_staff_invite_sends" ("wedding_id");
ALTER TABLE "event_staff_invite_sends" ADD CONSTRAINT "event_staff_invite_sends_wedding_id_fkey"
  FOREIGN KEY ("wedding_id") REFERENCES "weddings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_staff_invite_sends" ADD CONSTRAINT "event_staff_invite_sends_sender_user_id_fkey"
  FOREIGN KEY ("sender_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "event_staff_invite_sends" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_staff_invite_sends" FORCE ROW LEVEL SECURITY;
-- A contagem é da pessoa, em qualquer casamento; a linha só nasce no nome dela.
CREATE POLICY "event_staff_invite_sends_own_select" ON "event_staff_invite_sends" FOR SELECT
  USING ("sender_user_id" = current_user_id());
CREATE POLICY "event_staff_invite_sends_member_insert" ON "event_staff_invite_sends" FOR INSERT
  WITH CHECK ("sender_user_id" = current_user_id()
              AND "wedding_id" IN (SELECT active_wedding_ids())
              AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()));
REVOKE UPDATE, DELETE ON "event_staff_invite_sends" FROM kore_app;

-- O convite pelo hash do token: quem abre ainda não tem vínculo nem acesso.
CREATE FUNCTION event_staff_invitation_by_token(p_token_hash text) RETURNS jsonb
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

-- O aceite (RN04): só o convite pendente, não vencido, do e-mail da conta da
-- requisição, em casamento sem bloqueio nem exclusão agendada. O fim da janela,
-- que depende da data atual, é conferido pela aplicação sob a trava do
-- casamento. Um acesso anterior da mesma pessoa no casamento é encerrado.
CREATE FUNCTION accept_event_staff_invitation(p_token_hash text, p_now timestamptz) RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    me uuid := public.current_user_id();
    target record;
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
    UPDATE public.event_staff_accesses
      SET revoked_at = p_now, updated_at = p_now
      WHERE wedding_id = target.wedding_id AND user_id = me AND revoked_at IS NULL;
    UPDATE public.event_staff_accesses
      SET status = 'accepted', user_id = me, accepted_at = p_now, updated_at = p_now
      WHERE id = target.id;
    RETURN target.id;
  END
  $$;

GRANT SELECT ON "partners" TO kore_rls;
GRANT UPDATE ("status", "user_id", "accepted_at", "revoked_at", "updated_at")
  ON "event_staff_accesses" TO kore_rls;
ALTER FUNCTION event_staff_invitation_by_token(text) OWNER TO kore_rls;
ALTER FUNCTION accept_event_staff_invitation(text, timestamptz) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION event_staff_invitation_by_token(text),
  accept_event_staff_invitation(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION event_staff_invitation_by_token(text),
  accept_event_staff_invitation(text, timestamptz) TO kore_app;
