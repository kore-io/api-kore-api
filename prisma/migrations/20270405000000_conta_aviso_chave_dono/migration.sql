-- A trava do destinatário do aviso vale também na sessão de dono (decisão 487): as
-- políticas de INSERT se somam, e a dos donos (F7) não olhava para quem o aviso ia.
-- Os avisos da chave só vão a pessoas donas, inclusive o da saída de um dono, gravado
-- para quem fica antes de o vínculo encerrar. A cópia ao e-mail antigo de quem não é
-- dona continua pela pix_key_notices_pix_like_text_insert.
DROP POLICY "pix_key_notices_owner_insert" ON "pix_key_notices";
CREATE POLICY "pix_key_notices_owner_insert" ON "pix_key_notices" FOR INSERT
  WITH CHECK ("wedding_id" IN (SELECT owned_wedding_ids())
              AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id())
              AND "sent_at" IS NULL AND "queued_at" IS NULL
              AND EXISTS (SELECT 1 FROM "memberships" m
                          WHERE m."wedding_id" = "pix_key_notices"."wedding_id"
                            AND m."user_id" = "pix_key_notices"."recipient_user_id"
                            AND m."role" = 'owner' AND m."removed_at" IS NULL));
