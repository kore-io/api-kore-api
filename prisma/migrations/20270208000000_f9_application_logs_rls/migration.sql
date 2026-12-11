-- Defesa em profundidade (decisão 481(3)): a equipe do evento só grava log do
-- casamento da transação e no próprio nome. A RLS ligada vale para todo papel
-- sem BYPASSRLS: o kore_app segue inserindo como antes; o kore_backoffice e o
-- kore_rls (funções que registram no log) a atravessam. O kore_event_staff não
-- herda a policy do kore_app (a concessão é com INHERIT FALSE).
ALTER TABLE "application_logs" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "application_logs_app_insert" ON "application_logs" FOR INSERT TO kore_app
  WITH CHECK (true);

CREATE POLICY "application_logs_event_staff_insert" ON "application_logs"
  FOR INSERT TO kore_event_staff
  WITH CHECK ("wedding_id" = current_wedding_id() AND "actor_user_id" = current_user_id());
