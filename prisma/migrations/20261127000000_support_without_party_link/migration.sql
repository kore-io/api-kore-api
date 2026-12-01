-- O link do grupo nunca chega ao Ver como o casal (decisão 412(1); Backoffice
-- RN08 e decisão 407(1)): o `link_token` é credencial, e quem só lê não pode
-- responder o convite em nome do grupo. O suporte lê o resto da linha.
REVOKE SELECT ON "parties" FROM kore_support;
GRANT SELECT (
  "id", "created_at", "updated_at", "wedding_id", "name", "internal_note",
  "link_version", "link_regenerated_at", "contact_guest_id", "plus_one_slots",
  "delivery_status", "responded_at", "deleted_at", "sent_at", "first_viewed_at",
  "last_channel", "last_reminder_at", "last_response_actor",
  "last_response_user_id", "last_signed_by_guest_id", "save_the_date_sent_at",
  "version"
) ON "parties" TO kore_support;
