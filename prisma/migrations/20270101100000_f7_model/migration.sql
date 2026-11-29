-- CreateEnum
CREATE TYPE "pix_key_kind" AS ENUM ('first', 'change', 'holder');

-- CreateEnum
CREATE TYPE "pix_key_cancel_reason" AS ENUM ('user', 'link', 'expired', 'blocked', 'deletion_scheduled', 'requester_removed', 'access_email_changed');

-- CreateEnum
CREATE TYPE "gift_kind" AS ENUM ('item', 'fund');

-- AlterTable
ALTER TABLE "notification_email_states" ADD COLUMN     "gift_emailed_through" TIMESTAMPTZ(3),
ADD COLUMN     "gift_last_immediate_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "wedding_stats" ADD COLUMN     "first_gift_declared_at" TIMESTAMPTZ(3),
ADD COLUMN     "pix_key_activated_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "pix_keys" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "wedding_id" UUID NOT NULL,
    "key_type" "pix_key_type" NOT NULL,
    "kind" "pix_key_kind" NOT NULL,
    "key_encrypted" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "key_masked" TEXT NOT NULL,
    "holder_name" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "status" "pix_key_status" NOT NULL DEFAULT 'pending_confirmation',
    "requested_by_user_id" UUID,
    "confirm_token_hash" TEXT,
    "confirm_expires_at" TIMESTAMPTZ(3),
    "confirmed_at" TIMESTAMPTZ(3),
    "active_from" TIMESTAMPTZ(3),
    "replaced_at" TIMESTAMPTZ(3),
    "canceled_at" TIMESTAMPTZ(3),
    "canceled_by_user_id" UUID,
    "cancel_reason" "pix_key_cancel_reason",

    CONSTRAINT "pix_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pix_key_cancel_tokens" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "wedding_id" UUID NOT NULL,
    "pix_key_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "used_at" TIMESTAMPTZ(3),

    CONSTRAINT "pix_key_cancel_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gifts" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "wedding_id" UUID NOT NULL,
    "kind" "gift_kind" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "image_id" UUID,
    "amount_cents" INTEGER,
    "suggested_amounts_cents" INTEGER[],
    "position" INTEGER NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "gifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "declared_gifts" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "wedding_id" UUID NOT NULL,
    "gift_id" UUID,
    "gift_title" TEXT NOT NULL,
    "party_id" UUID,
    "signed_by_guest_id" UUID,
    "amount_cents" INTEGER NOT NULL,
    "message" TEXT,
    "withdrawn_at" TIMESTAMPTZ(3),
    "hidden_at" TIMESTAMPTZ(3),
    "hidden_by_user_id" UUID,
    "idempotency_key" UUID NOT NULL,
    "request_hash" TEXT NOT NULL,

    CONSTRAINT "declared_gifts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_pix_keys_wedding_id_created_at" ON "pix_keys"("wedding_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_pix_keys_requested_by_user_id" ON "pix_keys"("requested_by_user_id");

-- CreateIndex
CREATE INDEX "idx_pix_keys_canceled_by_user_id" ON "pix_keys"("canceled_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_pix_keys_wedding_id_id" ON "pix_keys"("wedding_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_pix_key_cancel_tokens_token_hash" ON "pix_key_cancel_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "idx_pix_key_cancel_tokens_wedding_id_pix_key_id" ON "pix_key_cancel_tokens"("wedding_id", "pix_key_id");

-- CreateIndex
CREATE INDEX "idx_pix_key_cancel_tokens_user_id" ON "pix_key_cancel_tokens"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_gifts_wedding_id_id" ON "gifts"("wedding_id", "id");

-- CreateIndex
CREATE INDEX "idx_declared_gifts_wedding_id_party_id_created_at" ON "declared_gifts"("wedding_id", "party_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_declared_gifts_wedding_id_signed_by_guest_id" ON "declared_gifts"("wedding_id", "signed_by_guest_id");

-- CreateIndex
CREATE INDEX "idx_declared_gifts_hidden_by_user_id" ON "declared_gifts"("hidden_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_declared_gifts_wedding_id_idempotency_key" ON "declared_gifts"("wedding_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "pix_keys" ADD CONSTRAINT "pix_keys_wedding_id_fkey" FOREIGN KEY ("wedding_id") REFERENCES "weddings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pix_keys" ADD CONSTRAINT "pix_keys_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pix_keys" ADD CONSTRAINT "pix_keys_canceled_by_user_id_fkey" FOREIGN KEY ("canceled_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pix_key_cancel_tokens" ADD CONSTRAINT "pix_key_cancel_tokens_wedding_id_fkey" FOREIGN KEY ("wedding_id") REFERENCES "weddings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pix_key_cancel_tokens" ADD CONSTRAINT "pix_key_cancel_tokens_wedding_id_pix_key_id_fkey" FOREIGN KEY ("wedding_id", "pix_key_id") REFERENCES "pix_keys"("wedding_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pix_key_cancel_tokens" ADD CONSTRAINT "pix_key_cancel_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_wedding_id_fkey" FOREIGN KEY ("wedding_id") REFERENCES "weddings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "declared_gifts" ADD CONSTRAINT "declared_gifts_wedding_id_fkey" FOREIGN KEY ("wedding_id") REFERENCES "weddings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "declared_gifts" ADD CONSTRAINT "declared_gifts_hidden_by_user_id_fkey" FOREIGN KEY ("hidden_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- SQL manual (specs da F7; decisões 375, 379, 381 e 382) ----------------------

-- Chave Pix do casal (RN02, RN07, RN08, RN16) ---------------------------------
ALTER TABLE "pix_keys" ADD CONSTRAINT "chk_pix_keys_pending_activation"
  CHECK ("status" <> 'pending_activation' OR "active_from" IS NOT NULL);
ALTER TABLE "pix_keys" ADD CONSTRAINT "chk_pix_keys_canceled"
  CHECK (("status" = 'canceled') = ("canceled_at" IS NOT NULL)
         AND ("status" = 'canceled') = ("cancel_reason" IS NOT NULL));
ALTER TABLE "pix_keys" ADD CONSTRAINT "chk_pix_keys_confirm_token"
  CHECK ("status" = 'pending_confirmation' OR "confirm_token_hash" IS NULL);
ALTER TABLE "pix_keys" ADD CONSTRAINT "chk_pix_keys_holder"
  CHECK (char_length("holder_name") BETWEEN 1 AND 80 AND char_length("city") BETWEEN 1 AND 60);
-- Só o nome ou a cidade vale na confirmação, sem as 48 h (RN08).
ALTER TABLE "pix_keys" ADD CONSTRAINT "chk_pix_keys_holder_active_from"
  CHECK ("kind" <> 'holder' OR "confirmed_at" IS NULL
         OR "active_from" IS NOT DISTINCT FROM "confirmed_at");
-- Uma ativa e uma pendência por casamento (decisão 375, T1; RN07).
CREATE UNIQUE INDEX "uq_pix_keys_wedding_id_active"
  ON "pix_keys" ("wedding_id") WHERE "status" = 'active';
CREATE UNIQUE INDEX "uq_pix_keys_wedding_id_pending"
  ON "pix_keys" ("wedding_id") WHERE "status" IN ('pending_confirmation', 'pending_activation');
-- A rotina que grava a ativação (RN07).
CREATE INDEX "idx_pix_keys_active_from_pending"
  ON "pix_keys" ("active_from") WHERE "status" = 'pending_activation';
-- A mesma chave em outra conta (RN13), nos dois lados.
CREATE INDEX "idx_pix_keys_key_hash_active"
  ON "pix_keys" ("key_hash") WHERE "status" = 'active';
CREATE INDEX "idx_referrer_pix_keys_key_hash_active"
  ON "referrer_pix_keys" ("key_hash") WHERE "status" = 'active';

-- As pessoas donas leem todas as linhas do casamento; os outros vínculos, só a
-- chave em vigor (RN01 e RN16). Sem o cifrado e os hashes, e sem escrita: quem
-- grava são funções SECURITY DEFINER (PRs seguintes) e o kore_backoffice.
ALTER TABLE "pix_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pix_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY "pix_keys_owner_select" ON "pix_keys" FOR SELECT
  USING ("wedding_id" IN (SELECT owned_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()));
CREATE POLICY "pix_keys_member_select" ON "pix_keys" FOR SELECT
  USING ("wedding_id" IN (SELECT active_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id())
         AND ("status" = 'active'
              OR ("status" = 'pending_activation' AND "active_from" <= now())));
REVOKE ALL ON "pix_keys" FROM kore_app;
GRANT SELECT ("id", "created_at", "updated_at", "wedding_id", "key_type", "kind", "key_masked",
              "holder_name", "city", "status", "requested_by_user_id", "confirm_expires_at",
              "confirmed_at", "active_from", "replaced_at", "canceled_at", "canceled_by_user_id",
              "cancel_reason")
  ON "pix_keys" TO kore_app;

-- Os tokens de cancelar: nada para o kore_app (RN10).
ALTER TABLE "pix_key_cancel_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pix_key_cancel_tokens" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON "pix_key_cancel_tokens" FROM kore_app;

-- Ver como o casal (RN12; decisão 379(c)): a chave só na sessão de um Admin;
-- o suporte não a lê nem pelo banco.
CREATE FUNCTION support_session_is_admin() RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.support_sessions s
      JOIN public.users u ON u.id = s.admin_user_id
      WHERE s.id = NULLIF(current_setting('app.support_session_id', true), '')::uuid
        AND s.wedding_id = public.current_wedding_id()
        AND s.ended_at IS NULL AND u.platform_role = 'admin')
  $$;
GRANT SELECT ON "support_sessions", "users" TO kore_rls;
ALTER FUNCTION support_session_is_admin() OWNER TO kore_rls;
REVOKE ALL ON FUNCTION support_session_is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION support_session_is_admin() TO kore_support;
GRANT SELECT ("id", "created_at", "updated_at", "wedding_id", "key_type", "kind", "key_masked",
              "holder_name", "city", "status", "requested_by_user_id", "confirm_expires_at",
              "confirmed_at", "active_from", "replaced_at", "canceled_at", "canceled_by_user_id",
              "cancel_reason")
  ON "pix_keys" TO kore_support;
CREATE POLICY "pix_keys_support_select" ON "pix_keys" FOR SELECT TO kore_support
  USING ("wedding_id" = current_wedding_id() AND support_session_is_admin());

-- Lista de presentes (RN01 a RN07) --------------------------------------------
ALTER TABLE "gifts" ADD CONSTRAINT "chk_gifts_texts"
  CHECK (char_length("title") BETWEEN 1 AND 80
         AND ("description" IS NULL OR char_length("description") <= 500));
ALTER TABLE "gifts" ADD CONSTRAINT "chk_gifts_item"
  CHECK (("kind" = 'item') = ("amount_cents" IS NOT NULL));
ALTER TABLE "gifts" ADD CONSTRAINT "chk_gifts_fund"
  CHECK (("kind" = 'fund') = ("suggested_amounts_cents" IS NOT NULL));
-- De R$ 1 a R$ 20.000; a cota tem de 1 a 4 valores. A ordem e a repetição são
-- conferidas na aplicação.
ALTER TABLE "gifts" ADD CONSTRAINT "chk_gifts_amount"
  CHECK ("amount_cents" IS NULL OR "amount_cents" BETWEEN 100 AND 2000000);
ALTER TABLE "gifts" ADD CONSTRAINT "chk_gifts_suggested_amounts"
  CHECK ("suggested_amounts_cents" IS NULL
         OR (cardinality("suggested_amounts_cents") BETWEEN 1 AND 4
             AND array_ndims("suggested_amounts_cents") = 1
             AND array_position("suggested_amounts_cents", NULL) IS NULL
             AND 100 <= ALL ("suggested_amounts_cents")
             AND 2000000 >= ALL ("suggested_amounts_cents")));
CREATE INDEX "idx_gifts_wedding_id_position"
  ON "gifts" ("wedding_id", "position") WHERE "deleted_at" IS NULL;
-- A foto do presente é do mesmo casamento; se a imagem sair, o cartão cai na
-- padrão (RN02).
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_image_fkey"
  FOREIGN KEY ("wedding_id", "image_id") REFERENCES "site_images" ("wedding_id", "id")
  ON DELETE SET NULL ("image_id");
CREATE INDEX "idx_gifts_wedding_id_image_id" ON "gifts" ("wedding_id", "image_id");

-- O casal e a colaboradora montam a lista (RN04). Apagar de vez é do expurgo
-- (kore_backoffice); o casamento do presente não muda.
ALTER TABLE "gifts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "gifts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "gifts_member_select" ON "gifts" FOR SELECT
  USING ("wedding_id" IN (SELECT active_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()));
CREATE POLICY "gifts_member_insert" ON "gifts" FOR INSERT
  WITH CHECK ("wedding_id" IN (SELECT active_wedding_ids())
              AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()));
CREATE POLICY "gifts_member_update" ON "gifts" FOR UPDATE
  USING ("wedding_id" IN (SELECT active_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()))
  WITH CHECK ("wedding_id" IN (SELECT active_wedding_ids()));
REVOKE UPDATE, DELETE ON "gifts" FROM kore_app;
GRANT UPDATE ("kind", "title", "description", "image_id", "amount_cents",
              "suggested_amounts_cents", "position", "closed_at", "deleted_at", "updated_at")
  ON "gifts" TO kore_app;
-- O grupo vê só o que está na lista, e só as colunas do site.
GRANT SELECT ("id", "wedding_id", "kind", "title", "amount_cents", "suggested_amounts_cents",
              "closed_at", "deleted_at")
  ON "gifts" TO kore_party;
CREATE POLICY "gifts_party_select" ON "gifts" FOR SELECT TO kore_party
  USING (current_party_id() IS NOT NULL AND "wedding_id" = current_wedding_id()
         AND "closed_at" IS NULL AND "deleted_at" IS NULL);
GRANT SELECT ON "gifts" TO kore_support;
CREATE POLICY "gifts_support_select" ON "gifts" FOR SELECT TO kore_support
  USING ("wedding_id" = current_wedding_id());

-- Presentes informados (RN04, RN07, RN08 e RN13) ------------------------------
ALTER TABLE "declared_gifts" ADD CONSTRAINT "chk_declared_gifts_values"
  CHECK ("amount_cents" BETWEEN 100 AND 2000000
         AND char_length("gift_title") BETWEEN 1 AND 80
         AND ("message" IS NULL OR char_length("message") <= 500));
-- Sem assinante não há mensagem: o expurgo de quem assinou limpa as duas antes
-- (nenhum caminho esquece).
ALTER TABLE "declared_gifts" ADD CONSTRAINT "chk_declared_gifts_message_signer"
  CHECK ("message" IS NULL OR "signed_by_guest_id" IS NOT NULL);
ALTER TABLE "declared_gifts" ADD CONSTRAINT "chk_declared_gifts_hidden_by"
  CHECK ("hidden_by_user_id" IS NULL OR "hidden_at" IS NOT NULL);
-- Presente, grupo ou convidado expurgado: só a coluna do filho fica nula (375, T7).
ALTER TABLE "declared_gifts" ADD CONSTRAINT "declared_gifts_gift_fkey"
  FOREIGN KEY ("wedding_id", "gift_id") REFERENCES "gifts" ("wedding_id", "id")
  ON DELETE SET NULL ("gift_id");
ALTER TABLE "declared_gifts" ADD CONSTRAINT "declared_gifts_party_fkey"
  FOREIGN KEY ("wedding_id", "party_id") REFERENCES "parties" ("wedding_id", "id")
  ON DELETE SET NULL ("party_id");
ALTER TABLE "declared_gifts" ADD CONSTRAINT "declared_gifts_signed_by_guest_fkey"
  FOREIGN KEY ("wedding_id", "signed_by_guest_id") REFERENCES "guests" ("wedding_id", "id")
  ON DELETE SET NULL ("signed_by_guest_id");
CREATE INDEX "idx_declared_gifts_listed"
  ON "declared_gifts" ("wedding_id", "created_at" DESC, "id" DESC)
  WHERE "withdrawn_at" IS NULL AND "hidden_at" IS NULL;
CREATE INDEX "idx_declared_gifts_hidden"
  ON "declared_gifts" ("wedding_id", "created_at" DESC, "id" DESC)
  WHERE "withdrawn_at" IS NULL AND "hidden_at" IS NOT NULL;
CREATE INDEX "idx_declared_gifts_wedding_id_gift_id"
  ON "declared_gifts" ("wedding_id", "gift_id") WHERE "withdrawn_at" IS NULL;

-- O app lê pelo vínculo (o recorte por papel é na resposta, RN08) e só o casal
-- oculta e reexibe (RN07). Nada se apaga por aqui.
ALTER TABLE "declared_gifts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "declared_gifts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "declared_gifts_member_select" ON "declared_gifts" FOR SELECT
  USING ("wedding_id" IN (SELECT active_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()));
CREATE POLICY "declared_gifts_owner_update" ON "declared_gifts" FOR UPDATE
  USING ("wedding_id" IN (SELECT owned_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()))
  WITH CHECK ("wedding_id" IN (SELECT owned_wedding_ids())
              AND ("hidden_by_user_id" IS NULL OR "hidden_by_user_id" = current_user_id()));
REVOKE INSERT, UPDATE, DELETE ON "declared_gifts" FROM kore_app;
GRANT UPDATE ("hidden_at", "hidden_by_user_id", "updated_at") ON "declared_gifts" TO kore_app;
-- O grupo informa em nome próprio (presente na lista e quem assina do próprio
-- grupo), lê os próprios avisos sem a ocultação e só desfaz.
GRANT SELECT ("id", "created_at", "updated_at", "wedding_id", "gift_id", "gift_title", "party_id",
              "signed_by_guest_id", "amount_cents", "message", "withdrawn_at",
              "idempotency_key", "request_hash")
  ON "declared_gifts" TO kore_party;
GRANT INSERT ("id", "created_at", "updated_at", "wedding_id", "gift_id", "gift_title", "party_id",
              "signed_by_guest_id", "amount_cents", "message", "idempotency_key", "request_hash")
  ON "declared_gifts" TO kore_party;
GRANT UPDATE ("withdrawn_at", "updated_at") ON "declared_gifts" TO kore_party;
CREATE POLICY "declared_gifts_party_select" ON "declared_gifts" FOR SELECT TO kore_party
  USING ("party_id" = current_party_id() AND "wedding_id" = current_wedding_id());
CREATE POLICY "declared_gifts_party_insert" ON "declared_gifts" FOR INSERT TO kore_party
  WITH CHECK ("party_id" = current_party_id() AND "wedding_id" = current_wedding_id()
              AND "withdrawn_at" IS NULL AND "hidden_at" IS NULL
              AND "gift_id" IN (SELECT g."id" FROM "gifts" g)
              AND "signed_by_guest_id" IN (SELECT m."id" FROM "guests" m
                                           WHERE m."deleted_at" IS NULL));
CREATE POLICY "declared_gifts_party_update" ON "declared_gifts" FOR UPDATE TO kore_party
  USING ("party_id" = current_party_id() AND "wedding_id" = current_wedding_id())
  WITH CHECK ("party_id" = current_party_id() AND "wedding_id" = current_wedding_id()
              AND "withdrawn_at" IS NOT NULL);
GRANT SELECT ON "declared_gifts" TO kore_support;
CREATE POLICY "declared_gifts_support_select" ON "declared_gifts" FOR SELECT TO kore_support
  USING ("wedding_id" = current_wedding_id());

-- A marca do primeiro presente informado, na transação do grupo (RN14).
GRANT UPDATE ("first_gift_declared_at") ON "wedding_stats" TO kore_party;

-- Central: o tipo gift é só das pessoas donas (Presentes informados RN10).
DROP POLICY "notifications_own_select" ON "notifications";
DROP POLICY "notifications_own_update" ON "notifications";
CREATE POLICY "notifications_own_select" ON "notifications" FOR SELECT
  USING ("user_id" = current_user_id()
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id())
         AND (("type" = 'rsvp' AND "wedding_id" IN (SELECT active_wedding_ids()))
              OR ("type" = 'wedding_published'
                  AND ("wedding_id" IN (SELECT active_wedding_ids())
                       OR "wedding_id" IN (SELECT referred_wedding_ids())))
              OR ("type" IN ('billing', 'gift') AND "wedding_id" IN (SELECT owned_wedding_ids()))
              OR "type" IN ('membership_removed', 'commission', 'referrer_reassigned')));
CREATE POLICY "notifications_own_update" ON "notifications" FOR UPDATE
  USING ("user_id" = current_user_id()
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id())
         AND (("type" = 'rsvp' AND "wedding_id" IN (SELECT active_wedding_ids()))
              OR ("type" = 'wedding_published'
                  AND ("wedding_id" IN (SELECT active_wedding_ids())
                       OR "wedding_id" IN (SELECT referred_wedding_ids())))
              OR ("type" IN ('billing', 'gift') AND "wedding_id" IN (SELECT owned_wedding_ids()))
              OR "type" IN ('membership_removed', 'commission', 'referrer_reassigned')))
  WITH CHECK ("user_id" = current_user_id());
