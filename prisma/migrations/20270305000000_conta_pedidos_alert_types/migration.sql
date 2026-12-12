-- Fila do titular e execução pelo Admin (card 82, C5; Conta RN18 e RN19; decisões 484(5) e (15)).
-- Os valores novos do enum ficam numa migration só deles: o Postgres não deixa usar o
-- valor na transação que o cria, e a seguinte já os usa.
ALTER TYPE "alert_type" ADD VALUE 'data_subject_deadline';
ALTER TYPE "alert_type" ADD VALUE 'data_subject_request_by_admin';
ALTER TYPE "alert_type" ADD VALUE 'data_subject_email_failed';
ALTER TYPE "alert_type" ADD VALUE 'organization_without_owner';
