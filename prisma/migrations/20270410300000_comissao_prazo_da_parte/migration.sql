-- O prazo mínimo da parte (decisões 521 e 524(1)): a data do pagamento mais os dias das
-- Configurações daquele momento. `available_at` é a previsão, e muda quando a parcela entra
-- antes ou depois do esperado; este não muda. Nulo na comissão de antes da divisão, que já nasceu
-- recebida. O código anterior não conhece a coluna e grava nulo.
ALTER TABLE "commissions" ADD COLUMN "hold_until" TIMESTAMPTZ(3);
