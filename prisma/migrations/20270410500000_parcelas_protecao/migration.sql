-- Duas garantias que o código já respeita, agora também no banco (decisões 521(2) e 524(1)).
-- Compatível com o código anterior: ele só grava a entrada quando ainda não há uma, e cria de
-- uma vez todas as partes de um pagamento, com o mesmo total.
--
-- As duas valem só para o que for gravado daqui em diante. Conferência antes de aplicar em
-- produção (precisa devolver 0 linhas):
--   SELECT payment_id FROM commissions
--   GROUP BY payment_id HAVING count(DISTINCT installment_count) > 1;
--
-- Para voltar atrás: apagar os dois triggers e as duas funções; nenhum dado muda.

-- O recebimento da parcela é gravado uma vez e não volta atrás, como em `commissions`.
CREATE FUNCTION payment_installments_received_once() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = 'check_violation',
      MESSAGE = 'payment_installments.received_at não muda depois de gravado';
  END
  $$;
REVOKE ALL ON FUNCTION payment_installments_received_once() FROM PUBLIC;
CREATE TRIGGER trg_payment_installments_received_once
  BEFORE UPDATE OF "received_at" ON "payment_installments"
  FOR EACH ROW
  WHEN (OLD.received_at IS NOT NULL AND NEW.received_at IS DISTINCT FROM OLD.received_at)
  EXECUTE FUNCTION payment_installments_received_once();

-- As partes de um pagamento têm o mesmo total: a parcela de cada parte sai dele, e duas
-- divisões misturadas pagariam a comissão duas vezes. Um CHECK não vê as outras linhas. O
-- pagamento é travado para duas gravações ao mesmo tempo não passarem juntas; quem cria a
-- comissão já o trava antes (Publicar e pagar RN18). AFTER: vê a instrução inteira.
CREATE FUNCTION commissions_same_installment_count() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM payments WHERE id = NEW.payment_id FOR NO KEY UPDATE;
    IF EXISTS (SELECT 1 FROM commissions c
               WHERE c.payment_id = NEW.payment_id
                 AND c.installment_count <> NEW.installment_count) THEN
      RAISE EXCEPTION USING ERRCODE = 'check_violation',
        MESSAGE = 'commissions.installment_count é igual em todas as partes do pagamento';
    END IF;
    RETURN NULL;
  END
  $$;
REVOKE ALL ON FUNCTION commissions_same_installment_count() FROM PUBLIC;
CREATE TRIGGER trg_commissions_same_installment_count
  AFTER INSERT OR UPDATE OF "payment_id", "installment_count" ON "commissions"
  FOR EACH ROW EXECUTE FUNCTION commissions_same_installment_count();
