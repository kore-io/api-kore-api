-- Fim dos 7 dias da exclusão da conta (card 82, C3; Conta RN10 a RN13; decisão 484(8)).
-- Os valores novos dos enums ficam numa migration só deles: o Postgres não deixa usar
-- o valor na transação que o cria, e a seguinte já os usa.
ALTER TYPE "user_status" ADD VALUE 'deleted';
ALTER TYPE "event_staff_revoked_reason" ADD VALUE 'account_deleted';
ALTER TYPE "alert_type" ADD VALUE 'wedding_contact_missing';
