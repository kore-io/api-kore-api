-- Os alertas da troca do próprio e-mail (card 82, C1; Conta RN03; decisão 484).
-- Em migration própria: valor novo de enum não se usa na mesma transação.
ALTER TYPE "alert_type" ADD VALUE 'email_change_canceled';
ALTER TYPE "alert_type" ADD VALUE 'email_change_cancel_blocked';
