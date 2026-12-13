-- Devoluções e reclamações de e-mail (ADR-35; decisão 509): a marca do endereço
-- atual da conta. Com ela, param os resumos e avisos de rotina; login, segurança
-- e dinheiro continuam.
CREATE TYPE "email_issue" AS ENUM ('bounce', 'complaint');

ALTER TABLE "users"
  ADD COLUMN "email_issue" "email_issue",
  ADD COLUMN "email_issue_at" TIMESTAMPTZ(3);
ALTER TABLE "users" ADD CONSTRAINT "chk_users_email_issue"
  CHECK (("email_issue" IS NULL) = ("email_issue_at" IS NULL));

-- A API só tira a marca, no login com o código recebido (509(5)); quem marca é o
-- worker, pelo kore_backoffice.
GRANT UPDATE ("email_issue", "email_issue_at") ON "users" TO kore_app;

-- A marca é do endereço, não da pessoa: sai em toda troca de e-mail (pela pessoa,
-- pelo Cancelar, pelo staff) e na lápide, que deixa o e-mail nulo (509(5) e (6)).
CREATE FUNCTION users_clear_email_issue() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  NEW.email_issue := NULL;
  NEW.email_issue_at := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER "trg_users_clear_email_issue" BEFORE UPDATE OF "email" ON "users"
  FOR EACH ROW WHEN (OLD."email" IS DISTINCT FROM NEW."email")
  EXECUTE FUNCTION users_clear_email_issue();
