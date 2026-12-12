-- PR P (ponte entre o Agradecimento e a Conta).

-- O destinatário do aviso do texto com chave Pix passa a ser uma pessoa dona do
-- casamento (decisão 484(17)). A exceção é a cópia ao e-mail antigo: a linha é
-- da própria conta de quem salvou (que pode ser a cerimonialista), e só com um
-- Cancelar de troca de e-mail valendo.
DROP POLICY "pix_key_notices_pix_like_text_insert" ON "pix_key_notices";
CREATE POLICY "pix_key_notices_pix_like_text_insert" ON "pix_key_notices" FOR INSERT
  WITH CHECK ("kind" = 'pix_like_text'
              AND "wedding_id" IN (SELECT active_wedding_ids())
              AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id())
              AND "sent_at" IS NULL AND "queued_at" IS NULL
              AND (EXISTS (SELECT 1 FROM "memberships" m
                           WHERE m."wedding_id" = "pix_key_notices"."wedding_id"
                             AND m."user_id" = "pix_key_notices"."recipient_user_id"
                             AND m."role" = 'owner' AND m."removed_at" IS NULL)
                   OR ("recipient_user_id" = current_user_id()
                       AND EXISTS (SELECT 1 FROM "email_changes" c
                                   WHERE c."user_id" = current_user_id()
                                     AND c."canceled_at" IS NULL
                                     AND c."cancel_expires_at" > now()))));

-- Abrir o link da exportação (Conta RN21): a pessoa é a da sessão, lida pela
-- própria função, e não a que o chamador informa (defesa em profundidade).
DROP FUNCTION data_export_open(text, uuid, timestamptz);
CREATE FUNCTION data_export_open(p_token_hash text, p_now timestamptz)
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
      WHERE d.token_hash = p_token_hash AND d.user_id = public.current_user_id()), 'not_found')
  $$;
ALTER FUNCTION data_export_open(text, timestamptz) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION data_export_open(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data_export_open(text, timestamptz) TO kore_app;
