-- A parcela do cartão que passou 5 dias da previsão sem entrar (decisão 524(6)). Tipo próprio:
-- junto do webhook_failure, um alerta aberto do mesmo pagamento a esconderia.
ALTER TYPE "alert_type" ADD VALUE 'installment_late';
