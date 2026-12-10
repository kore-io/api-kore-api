-- O kore_party lê a parties só por coluna (decisão 465; Mesa e QR no site): o
-- link_token, a anotação interna e os envios saem do alcance do convidado. As
-- colunas são as que a policy parties_party_*, o RSVP, os presentes e a marca de
-- visualizado usam; as funções que ele chama são SECURITY DEFINER.
REVOKE SELECT ON "parties" FROM kore_party;
GRANT SELECT ("id", "wedding_id", "name", "version", "plus_one_slots", "delivery_status",
              "first_viewed_at", "deleted_at")
  ON "parties" TO kore_party;
