-- O que o casal vê no Pix pelo Asaas (decisões 511(3), 513 e 516(2)): desde
-- quando o banco analisa o pendente, e quando devolveu o que cancelou. O dono lê
-- pela RLS de payments; só o worker escreve, pelo kore_backoffice.
ALTER TABLE "payments"
  ADD COLUMN "under_review_at" TIMESTAMPTZ(3),
  ADD COLUMN "pix_returned_at" TIMESTAMPTZ(3);
-- Sem olhar o paid_at: o devolvido pode aparecer pago por outra cobrança da
-- mesma referência, e segue o caminho do cancelado que foi pago (RN08).
-- NOT VALID + VALIDATE dispensa a trava longa; as colunas nascem nulas.
ALTER TABLE "payments" ADD CONSTRAINT "chk_payments_pix_returned"
  CHECK ("pix_returned_at" IS NULL OR "method" = 'pix') NOT VALID;
ALTER TABLE "payments" VALIDATE CONSTRAINT "chk_payments_pix_returned";
