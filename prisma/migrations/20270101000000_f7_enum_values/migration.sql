-- F7, Presentes (card 78). As migrations da branch de integração f7 usam datas
-- de 2027 para aplicarem depois das correções do homolog que ainda vierem
-- antes da release. Os valores novos dos tipos que já existem vão num arquivo
-- próprio: o Postgres não deixa usar um valor na transação que o criou.
ALTER TYPE "alert_type" ADD VALUE 'pix_key_change_canceled';
ALTER TYPE "alert_type" ADD VALUE 'pix_key_shared';
ALTER TYPE "alert_type" ADD VALUE 'pix_code_flood';
ALTER TYPE "notification_type" ADD VALUE 'gift';
ALTER TYPE "product_event_name" ADD VALUE 'chave_pix_ativa';
ALTER TYPE "product_event_name" ADD VALUE 'primeiro_presente_informado';
