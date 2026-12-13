-- Quando o gateway aceitou, ou achou, o Pix do repasse neste processamento
-- (decisão 517(2) e (3)): dali em diante nenhuma falha diz que ele não foi
-- enviado, e 24 horas sem desfecho abrem o alerta de novo.
ALTER TABLE "payouts" ADD COLUMN "transfer_accepted_at" TIMESTAMPTZ(3);
