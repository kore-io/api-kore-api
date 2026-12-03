-- A Cobrança do Backoffice filtra e ordena pela data do pagamento, ou da
-- criação sem pagamento (RN03; decisão 419(2)), com o id no desempate. Índice
-- por expressão: o schema do Prisma não o descreve.
CREATE INDEX "idx_payments_effective_date"
  ON "payments" ((COALESCE("paid_at", "created_at")) DESC, "id" DESC);
