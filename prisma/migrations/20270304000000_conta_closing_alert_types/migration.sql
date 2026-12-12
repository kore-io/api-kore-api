-- Repasse de encerramento (card 82, C4; Conta RN15 e RN16; decisão 484(4)).
-- Os valores novos do enum ficam numa migration só deles: o Postgres não deixa usar o
-- valor na transação que o cria, e a seguinte já os usa.
ALTER TYPE "alert_type" ADD VALUE 'referrer_possible_return';
ALTER TYPE "alert_type" ADD VALUE 'closing_adjustment_written_off';
ALTER TYPE "alert_type" ADD VALUE 'closing_payout_check';
ALTER TYPE "alert_type" ADD VALUE 'closing_payout_stalled';
