-- O último login com o código ou o botão recebido no e-mail atual: a prova de que o
-- endereço recebe (decisão 509(5)). Antes, a prova era a linha em "sessions", que a
-- limpeza apaga e que só existe depois de a marca sair.
ALTER TABLE "users" ADD COLUMN "last_email_login_at" TIMESTAMPTZ(3);
GRANT UPDATE ("last_email_login_at") ON "users" TO kore_app;

-- A prova é do endereço, como a marca: sai na troca do e-mail e na lápide.
CREATE OR REPLACE FUNCTION users_clear_email_issue() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  NEW.email_issue := NULL;
  NEW.email_issue_at := NULL;
  NEW.last_email_login_at := NULL;
  RETURN NEW;
END $$;
