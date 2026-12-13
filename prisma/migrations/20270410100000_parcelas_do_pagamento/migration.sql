-- As parcelas do pagamento e quando cada uma entrou na conta do Kore (decisões 521(2) e
-- 524(1)). Fica no pagamento, e não na comissão: a parcela pode entrar antes de a comissão
-- existir (o valor menor que o Admin aplica depois). Só o backoffice e as rotinas leem e
-- gravam. A cobrança que já existe ganha as suas linhas na próxima consulta ao gateway.
CREATE TABLE "payment_installments" (
  "payment_id" UUID NOT NULL,
  "installment_number" SMALLINT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  "expected_at" TIMESTAMPTZ(3) NOT NULL,
  "received_at" TIMESTAMPTZ(3),
  CONSTRAINT "payment_installments_pkey" PRIMARY KEY ("payment_id", "installment_number")
);
ALTER TABLE "payment_installments" ADD CONSTRAINT "payment_installments_payment_id_fkey"
  FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payment_installments" ADD CONSTRAINT "chk_payment_installments_number"
  CHECK ("installment_number" BETWEEN 1 AND 12);

ALTER TABLE "payment_installments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_installments" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON "payment_installments" FROM kore_app;
