-- A caixa de saída dos avisos da chave Pix do casal (decisão 389; Chave Pix do
-- casal RN10 e RN14): o aviso é gravado na transação da troca e um job do worker
-- o entrega à fila de e-mail até o envio ser aceito. A mensagem leva links com
-- token, então fica cifrada, e é apagada quando sai.
ALTER TYPE "alert_type" ADD VALUE 'pix_key_notice_stuck';

CREATE TABLE "pix_key_notices" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "wedding_id" UUID NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "message_encrypted" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "queued_at" TIMESTAMPTZ(3),
    "sent_at" TIMESTAMPTZ(3),
    "alerted_at" TIMESTAMPTZ(3),

    CONSTRAINT "pix_key_notices_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_pix_key_notices_wedding_id" ON "pix_key_notices"("wedding_id");
CREATE INDEX "idx_pix_key_notices_recipient_user_id" ON "pix_key_notices"("recipient_user_id");
-- Os que ainda não saíram, do mais antigo ao mais novo.
CREATE INDEX "idx_pix_key_notices_pending" ON "pix_key_notices"("created_at") WHERE "sent_at" IS NULL;

ALTER TABLE "pix_key_notices" ADD CONSTRAINT "pix_key_notices_wedding_id_fkey" FOREIGN KEY ("wedding_id") REFERENCES "weddings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pix_key_notices" ADD CONSTRAINT "pix_key_notices_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Ou espera com a mensagem, ou saiu e não a guarda mais.
ALTER TABLE "pix_key_notices" ADD CONSTRAINT "chk_pix_key_notices_message"
  CHECK (("sent_at" IS NULL) = ("message_encrypted" IS NOT NULL));

-- O app só grava o aviso, e só a pessoa dona; quem lê e envia é o worker.
ALTER TABLE "pix_key_notices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pix_key_notices" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON "pix_key_notices" FROM kore_app;
GRANT INSERT ON "pix_key_notices" TO kore_app;
CREATE POLICY "pix_key_notices_owner_insert" ON "pix_key_notices" FOR INSERT
  WITH CHECK ("wedding_id" IN (SELECT owned_wedding_ids())
              AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id())
              AND "sent_at" IS NULL AND "queued_at" IS NULL);
