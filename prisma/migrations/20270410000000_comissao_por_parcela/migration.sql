-- Comissão por parcela (decisões 521 e 524(1) e (8)): uma linha por parcela, única por
-- pagamento e número. Até a divisão em partes, toda comissão nova continua 1 de 1.
--
-- A comissão que já existe vira 1 de 1, já recebida. No cartão isso seria pagar antes de
-- receber, então só vale onde não há comissão de verdade. Conferência antes de aplicar em
-- produção (precisa devolver 0 linhas):
--   SELECT c.id FROM commissions c JOIN payments p ON p.id = c.payment_id
--   WHERE p.method = 'card';
--
-- Para voltar atrás: o único de `payment_id` só volta se nenhum pagamento tiver mais de uma
-- comissão.
ALTER TABLE "commissions" ADD COLUMN "installment_number" SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE "commissions" ADD COLUMN "installment_count" SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE "commissions" ADD COLUMN "received_at" TIMESTAMPTZ(3);

UPDATE "commissions" c SET "received_at" = COALESCE(p."paid_at", c."created_at")
FROM "payments" p WHERE p."id" = c."payment_id";

DROP INDEX "uq_commissions_payment_id";
CREATE UNIQUE INDEX "uq_commissions_payment_id_installment_number"
  ON "commissions"("payment_id", "installment_number");

ALTER TABLE "commissions" ADD CONSTRAINT "chk_commissions_installment"
  CHECK ("installment_number" BETWEEN 1 AND "installment_count");
-- Nenhum caminho libera nem paga a parte de uma parcela que não entrou.
ALTER TABLE "commissions" ADD CONSTRAINT "chk_commissions_received"
  CHECK ("status" NOT IN ('available', 'paid') OR "received_at" IS NOT NULL);

-- O recebimento é gravado uma vez e não volta atrás, qualquer que seja quem grava.
CREATE FUNCTION commissions_received_once() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = 'check_violation',
      MESSAGE = 'commissions.received_at não muda depois de gravado';
  END
  $$;
REVOKE ALL ON FUNCTION commissions_received_once() FROM PUBLIC;
CREATE TRIGGER trg_commissions_received_once
  BEFORE UPDATE OF "received_at" ON "commissions"
  FOR EACH ROW
  WHEN (OLD.received_at IS NOT NULL AND NEW.received_at IS DISTINCT FROM OLD.received_at)
  EXECUTE FUNCTION commissions_received_once();
