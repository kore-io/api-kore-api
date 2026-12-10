-- F9, Dia do evento (card 81), PR 1: o modelo. As migrations da branch de
-- integração f9 vêm depois das da f7 (datas de 2027).

-- CreateEnum
CREATE TYPE "event_staff_status" AS ENUM ('pending', 'accepted');

-- CreateEnum
CREATE TYPE "event_staff_revoked_reason" AS ENUM ('collaborator_left', 'became_member');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "event_staff_terms_accepted_at" TIMESTAMPTZ(3),
ADD COLUMN     "event_staff_terms_version" TEXT;

-- AlterTable
ALTER TABLE "weddings" ADD COLUMN     "show_qr_on_site" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "show_table_on_site" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "guests" ADD COLUMN     "checked_in_at" TIMESTAMPTZ(3),
ADD COLUMN     "checked_in_by_user_id" UUID,
ADD COLUMN     "event_day_rev" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "restored_at" TIMESTAMPTZ(3),
ADD COLUMN     "seat_notice_ack_at" TIMESTAMPTZ(3),
ADD COLUMN     "seated_at" TIMESTAMPTZ(3),
ADD COLUMN     "seating_table_id" UUID;

-- CreateTable
CREATE TABLE "seating_tables" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "wedding_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "seats" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "seating_tables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_staff_accesses" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "wedding_id" UUID NOT NULL,
    "user_id" UUID,
    "email" CITEXT NOT NULL,
    "status" "event_staff_status" NOT NULL DEFAULT 'pending',
    "granted_by_user_id" UUID,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_reason" "event_staff_revoked_reason",

    CONSTRAINT "event_staff_accesses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_seating_tables_wedding_id_id" ON "seating_tables"("wedding_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_event_staff_accesses_token_hash" ON "event_staff_accesses"("token_hash");

-- CreateIndex
CREATE INDEX "idx_event_staff_accesses_user_id" ON "event_staff_accesses"("user_id");

-- CreateIndex
CREATE INDEX "idx_event_staff_accesses_granted_by_user_id" ON "event_staff_accesses"("granted_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_event_staff_accesses_wedding_id_id" ON "event_staff_accesses"("wedding_id", "id");

-- AddForeignKey
ALTER TABLE "guests" ADD CONSTRAINT "guests_checked_in_by_user_id_fkey" FOREIGN KEY ("checked_in_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seating_tables" ADD CONSTRAINT "seating_tables_wedding_id_fkey" FOREIGN KEY ("wedding_id") REFERENCES "weddings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_staff_accesses" ADD CONSTRAINT "event_staff_accesses_wedding_id_fkey" FOREIGN KEY ("wedding_id") REFERENCES "weddings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_staff_accesses" ADD CONSTRAINT "event_staff_accesses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_staff_accesses" ADD CONSTRAINT "event_staff_accesses_granted_by_user_id_fkey" FOREIGN KEY ("granted_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- O que o Prisma não escreve: CHECKs, índices parciais, grants, RLS, o papel
-- da equipe do evento e as funções.
-- ---------------------------------------------------------------------------

-- Mesas (Mapa de mesas RN03) --------------------------------------------------
ALTER TABLE "seating_tables" ADD CONSTRAINT "chk_seating_tables_values"
  CHECK (char_length("name") BETWEEN 1 AND 40 AND "name" = btrim("name")
         AND "seats" BETWEEN 1 AND 50);
-- Nome único no casamento, sem maiúscula nem acento; a removida libera o nome.
CREATE UNIQUE INDEX "uq_seating_tables_wedding_id_name_active"
  ON "seating_tables" ("wedding_id", lower(f_unaccent("name"))) WHERE "deleted_at" IS NULL;

ALTER TABLE "seating_tables" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "seating_tables" FORCE ROW LEVEL SECURITY;
CREATE POLICY "seating_tables_member_select" ON "seating_tables" FOR SELECT
  USING ("wedding_id" IN (SELECT active_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()));
CREATE POLICY "seating_tables_member_insert" ON "seating_tables" FOR INSERT
  WITH CHECK ("wedding_id" IN (SELECT active_wedding_ids())
              AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()));
CREATE POLICY "seating_tables_member_update" ON "seating_tables" FOR UPDATE
  USING ("wedding_id" IN (SELECT active_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()))
  WITH CHECK ("wedding_id" IN (SELECT active_wedding_ids()));
-- Remover é lógico (RN08); apagar de vez é do expurgo (kore_backoffice).
REVOKE UPDATE, DELETE ON "seating_tables" FROM kore_app;
GRANT UPDATE ("name", "seats", "version", "deleted_at", "updated_at") ON "seating_tables" TO kore_app;

-- Convidado: mesa, chegada e carimbos -----------------------------------------
-- A mesa é do mesmo casamento; se a linha sair, só a coluna da mesa fica nula.
ALTER TABLE "guests" ADD CONSTRAINT "guests_seating_table_fkey"
  FOREIGN KEY ("wedding_id", "seating_table_id") REFERENCES "seating_tables" ("wedding_id", "id")
  ON DELETE SET NULL ("seating_table_id");
CREATE INDEX "idx_guests_wedding_id_seating_table_id"
  ON "guests" ("wedding_id", "seating_table_id") WHERE "seating_table_id" IS NOT NULL;
CREATE INDEX "idx_guests_wedding_id_checked_in_at"
  ON "guests" ("wedding_id", "checked_in_at" DESC, "id" DESC)
  WHERE "checked_in_at" IS NOT NULL AND "deleted_at" IS NULL;
-- Quem marcou pode sumir (conta excluída, EE RN13); sem chegada não há quem.
ALTER TABLE "guests" ADD CONSTRAINT "chk_guests_checked_in_by"
  CHECK ("checked_in_by_user_id" IS NULL OR "checked_in_at" IS NOT NULL);
GRANT UPDATE ("seating_table_id", "checked_in_at", "checked_in_by_user_id", "seated_at",
              "restored_at", "seat_notice_ack_at")
  ON "guests" TO kore_app;

-- A base da revision do placar (decisão 417(3)): soma 1 em qualquer mudança da
-- linha. Mexer em NEW não pede GRANT na coluna, então vale para todo papel.
CREATE FUNCTION guests_bump_event_day_rev() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  NEW.event_day_rev := OLD.event_day_rev + 1;
  RETURN NEW;
END
$$;
CREATE TRIGGER "guests_bump_event_day_rev" BEFORE UPDATE ON "guests"
  FOR EACH ROW EXECUTE FUNCTION guests_bump_event_day_rev();

-- A equipe nunca põe a chegada no nome de outra pessoa (decisão 417(6) e (7)):
-- quando ela muda a chegada (marcar ou desfazer), quem marcou fica nulo ou é
-- ela. Trocar só a mesa não toca nas duas colunas.
CREATE FUNCTION guests_event_staff_check_in_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF current_user = 'kore_event_staff'
     AND (NEW.checked_in_at IS DISTINCT FROM OLD.checked_in_at
          OR NEW.checked_in_by_user_id IS DISTINCT FROM OLD.checked_in_by_user_id)
     AND NEW.checked_in_by_user_id IS NOT NULL
     AND NEW.checked_in_by_user_id IS DISTINCT FROM current_user_id() THEN
    RAISE EXCEPTION 'guests_event_staff_check_in_guard: chegada em nome de outra pessoa'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "guests_event_staff_check_in_guard" BEFORE UPDATE ON "guests"
  FOR EACH ROW EXECUTE FUNCTION guests_event_staff_check_in_guard();

-- Chaves do site (Mapa de mesas RN09) e o aceite da confidencialidade.
GRANT UPDATE ("show_table_on_site", "show_qr_on_site") ON "weddings" TO kore_app;
GRANT UPDATE ("event_staff_terms_version", "event_staff_terms_accepted_at") ON "users" TO kore_app;

-- Acessos da equipe do evento (Equipe do evento RN01, RN03 e RN04) -------------
ALTER TABLE "event_staff_accesses" ADD CONSTRAINT "chk_event_staff_accesses_accepted"
  CHECK (("status" = 'accepted') = ("accepted_at" IS NOT NULL AND "user_id" IS NOT NULL));
ALTER TABLE "event_staff_accesses" ADD CONSTRAINT "chk_event_staff_accesses_revoked_reason"
  CHECK ("revoked_reason" IS NULL OR "revoked_at" IS NOT NULL);
-- Um convite ou acesso ativo por e-mail e por pessoa em cada casamento.
CREATE UNIQUE INDEX "uq_event_staff_accesses_wedding_id_email_active"
  ON "event_staff_accesses" ("wedding_id", "email") WHERE "revoked_at" IS NULL;
CREATE UNIQUE INDEX "uq_event_staff_accesses_wedding_id_user_id_active"
  ON "event_staff_accesses" ("wedding_id", "user_id")
  WHERE "revoked_at" IS NULL AND "user_id" IS NOT NULL;

ALTER TABLE "event_staff_accesses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_staff_accesses" FORCE ROW LEVEL SECURITY;
CREATE POLICY "event_staff_accesses_member_select" ON "event_staff_accesses" FOR SELECT
  USING ("wedding_id" IN (SELECT active_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()));
-- A pessoa da equipe lê só a própria linha.
CREATE POLICY "event_staff_accesses_own_select" ON "event_staff_accesses" FOR SELECT
  USING ("user_id" = current_user_id());
CREATE POLICY "event_staff_accesses_member_insert" ON "event_staff_accesses" FOR INSERT
  WITH CHECK ("wedding_id" IN (SELECT active_wedding_ids())
              AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id())
              AND "granted_by_user_id" = current_user_id()
              AND "status" = 'pending' AND "user_id" IS NULL);
CREATE POLICY "event_staff_accesses_member_update" ON "event_staff_accesses" FOR UPDATE
  USING ("wedding_id" IN (SELECT active_wedding_ids())
         AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id()))
  WITH CHECK ("wedding_id" IN (SELECT active_wedding_ids()));
-- Reenviar troca o token e a validade; remover revoga. O aceite é outro caminho
-- (PR 3): quem aceita ainda não tem vínculo nem acesso.
REVOKE UPDATE, DELETE ON "event_staff_accesses" FROM kore_app;
GRANT UPDATE ("token_hash", "expires_at", "revoked_at", "revoked_reason", "updated_at")
  ON "event_staff_accesses" TO kore_app;
-- Ver como o casal (EE RN11): sem o hash do token.
GRANT SELECT ("id", "created_at", "updated_at", "wedding_id", "user_id", "email", "status",
              "granted_by_user_id", "expires_at", "accepted_at", "revoked_at", "revoked_reason")
  ON "event_staff_accesses" TO kore_support;
CREATE POLICY "event_staff_accesses_support_select" ON "event_staff_accesses" FOR SELECT
  TO kore_support USING ("wedding_id" = current_wedding_id());
GRANT SELECT ON "seating_tables" TO kore_support;
CREATE POLICY "seating_tables_support_select" ON "seating_tables" FOR SELECT TO kore_support
  USING ("wedding_id" = current_wedding_id());

-- O papel da equipe (Equipe do evento RN08; ADR-40) ---------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kore_event_staff') THEN
    CREATE ROLE kore_event_staff NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;
-- O kore_app entra no papel (SET ROLE) sem herdar os grants nem as policies.
GRANT kore_event_staff TO kore_app WITH INHERIT FALSE, SET TRUE;
GRANT USAGE ON SCHEMA public TO kore_event_staff;
-- As policies por vínculo das mesmas tabelas também são avaliadas neste papel;
-- quem é só equipe não tem vínculo, e elas não devolvem nada.
GRANT EXECUTE ON FUNCTION
  active_wedding_ids(), owned_wedding_ids(), current_user_id(), current_wedding_id()
  TO kore_event_staff;

-- Os casamentos em que a pessoa da requisição é equipe agora: acesso aceito e
-- não revogado, dentro da janela (da véspera às 00:00 ao dia seguinte às 12:00,
-- no fuso do casamento; RN05), sem bloqueio nem exclusão agendada (RN10). O
-- app.now só é escrito pela transação da equipe, a partir do relógio da
-- aplicação; sem ele vale o now() do banco.
CREATE FUNCTION event_staff_wedding_ids() RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH clock AS (
      SELECT coalesce(NULLIF(current_setting('app.now', true), '')::timestamptz, now()) AS at
    )
    SELECT a.wedding_id
    FROM public.event_staff_accesses a
    JOIN public.weddings w ON w.id = a.wedding_id
    CROSS JOIN clock
    WHERE a.user_id = public.current_user_id()
      AND a.status = 'accepted' AND a.revoked_at IS NULL
      AND w.status <> 'purged' AND w.blocked_at IS NULL AND w.deletion_scheduled_for IS NULL
      AND w.event_date IS NOT NULL
      AND clock.at >= ((w.event_date - 1)::timestamp
                       AT TIME ZONE coalesce(w.timezone, 'America/Sao_Paulo'))
      AND clock.at < (((w.event_date + 1) + time '12:00')
                      AT TIME ZONE coalesce(w.timezone, 'America/Sao_Paulo'))
  $$;

-- A primeira consulta da transação da equipe: o que ela precisa do casamento,
-- que ela não lê por tabela (decisão 417(2)). Sem acesso válido, nulo.
CREATE FUNCTION event_staff_context() RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'status', w.status,
      'eventDate', w.event_date,
      'timezone', w.timezone,
      'publishedAt', w.published_at
    )
    FROM public.weddings w
    WHERE w.id = public.current_wedding_id()
      AND w.id IN (SELECT public.event_staff_wedding_ids())
  $$;

-- Quem chama uma função com p_wedding tem de ter o casamento (decisão 417(7)):
-- vínculo, sessão de suporte aberta nele ou, com p_staff, equipe na janela.
CREATE FUNCTION event_day_caller_has(p_wedding uuid, p_staff boolean) RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.active_wedding_ids() AS m(id) WHERE m.id = p_wedding)
      OR (p_staff
          AND EXISTS (SELECT 1 FROM public.event_staff_wedding_ids() AS s(id) WHERE s.id = p_wedding))
      OR EXISTS (
        SELECT 1 FROM public.support_sessions s
        WHERE s.id = NULLIF(current_setting('app.support_session_id', true), '')::uuid
          AND s.wedding_id = p_wedding AND p_wedding = public.current_wedding_id()
          AND s.ended_at IS NULL)
  $$;

-- O grupo do QR (Check-in RN06; decisão 407(1)): a equipe não lê o link_token.
CREATE FUNCTION event_staff_party_by_token(p_wedding uuid, p_token text) RETURNS uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT p.id FROM public.parties p
    WHERE p.wedding_id = p_wedding AND p.link_token = p_token AND p.deleted_at IS NULL
      AND public.event_day_caller_has(p_wedding, true)
  $$;

-- Lugares ocupados por mesa (Mapa de mesas RN06; decisão 407(3)): confirmados e
-- pendentes fora da lixeira; só o bebê não conta (a faixa vazia conta).
CREATE FUNCTION seating_occupancy(p_wedding uuid)
  RETURNS TABLE (table_id uuid, occupied integer)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.id, count(g.id)::integer
    FROM public.seating_tables t
    LEFT JOIN public.guests g
      ON g.wedding_id = t.wedding_id AND g.seating_table_id = t.id
     AND g.deleted_at IS NULL AND g.rsvp_status <> 'declined'
     AND g.age_group IS DISTINCT FROM 'baby'
    WHERE t.wedding_id = p_wedding AND t.deleted_at IS NULL
      AND public.event_day_caller_has(p_wedding, true)
    GROUP BY t.id
  $$;

-- Os nomes de quem marcou chegada (decisão 417(6)): só o nome.
CREATE FUNCTION event_day_checked_in_names(p_wedding uuid)
  RETURNS TABLE (user_id uuid, name text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.id, u.name
    FROM public.users u
    WHERE u.id IN (SELECT g.checked_in_by_user_id FROM public.guests g
                   WHERE g.wedding_id = p_wedding AND g.deleted_at IS NULL)
      AND public.event_day_caller_has(p_wedding, true)
  $$;

-- Os nomes da lista da equipe (quem entrou e quem convidou), para o casal, a
-- colaboradora e o Ver como o casal; a equipe não vê a lista (RN06).
CREATE FUNCTION event_staff_names(p_wedding uuid)
  RETURNS TABLE (access_id uuid, name text, granted_by_name text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT a.id, u.name, g.name
    FROM public.event_staff_accesses a
    LEFT JOIN public.users u ON u.id = a.user_id
    LEFT JOIN public.users g ON g.id = a.granted_by_user_id
    WHERE a.wedding_id = p_wedding AND public.event_day_caller_has(p_wedding, false)
  $$;

-- Os e-mails que a própria pessoa já convidou, em todos os casamentos (RN03).
CREATE FUNCTION event_staff_suggestions() RETURNS SETOF text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT a.email::text
    FROM public.event_staff_accesses a
    WHERE a.granted_by_user_id = public.current_user_id()
    GROUP BY a.email
    ORDER BY max(a.created_at) DESC, a.email
    LIMIT 20
  $$;

GRANT SELECT ON "event_staff_accesses", "seating_tables", "guests", "parties", "users",
  "weddings", "support_sessions" TO kore_rls;

ALTER FUNCTION event_staff_wedding_ids() OWNER TO kore_rls;
ALTER FUNCTION event_staff_context() OWNER TO kore_rls;
ALTER FUNCTION event_day_caller_has(uuid, boolean) OWNER TO kore_rls;
ALTER FUNCTION event_staff_party_by_token(uuid, text) OWNER TO kore_rls;
ALTER FUNCTION seating_occupancy(uuid) OWNER TO kore_rls;
ALTER FUNCTION event_day_checked_in_names(uuid) OWNER TO kore_rls;
ALTER FUNCTION event_staff_names(uuid) OWNER TO kore_rls;
ALTER FUNCTION event_staff_suggestions() OWNER TO kore_rls;
REVOKE ALL ON FUNCTION event_staff_wedding_ids(), event_staff_context(),
  event_day_caller_has(uuid, boolean), event_staff_party_by_token(uuid, text),
  seating_occupancy(uuid), event_day_checked_in_names(uuid), event_staff_names(uuid),
  event_staff_suggestions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION event_staff_wedding_ids() TO kore_app, kore_event_staff;
GRANT EXECUTE ON FUNCTION event_staff_context() TO kore_event_staff;
GRANT EXECUTE ON FUNCTION event_staff_party_by_token(uuid, text), seating_occupancy(uuid),
  event_day_checked_in_names(uuid) TO kore_app, kore_event_staff, kore_support;
GRANT EXECUTE ON FUNCTION event_staff_names(uuid) TO kore_app, kore_support;
GRANT EXECUTE ON FUNCTION event_staff_suggestions() TO kore_app;
-- As funções acima chamam estas como donas (kore_rls).
GRANT EXECUTE ON FUNCTION current_user_id(), current_wedding_id(), active_wedding_ids()
  TO kore_rls;

-- O que a equipe lê e grava (RN06): por coluna, sem telefone, e-mail, restrição,
-- faixa etária, observação nem o link do grupo.
GRANT SELECT ("id", "wedding_id", "party_id", "name", "is_plus_one", "rsvp_status",
              "joined_party_at", "seating_table_id", "checked_in_at", "checked_in_by_user_id",
              "deleted_at", "event_day_rev")
  ON "guests" TO kore_event_staff;
-- O updated_at vai porque o Prisma o escreve em todo UPDATE.
GRANT UPDATE ("checked_in_at", "checked_in_by_user_id", "seating_table_id", "seated_at",
              "updated_at")
  ON "guests" TO kore_event_staff;
GRANT SELECT ("id", "wedding_id", "name", "link_version", "deleted_at", "version")
  ON "parties" TO kore_event_staff;
GRANT SELECT ON "seating_tables" TO kore_event_staff;
-- O log da chegada e da mudança de mesa sai na mesma transação; só escreve.
GRANT INSERT ON "application_logs" TO kore_event_staff;

-- Policies *_event_staff_*: o casamento da transação, com acesso válido agora; a
-- lixeira não aparece (decisão 407(3)).
CREATE POLICY "guests_event_staff_select" ON "guests" FOR SELECT TO kore_event_staff
  USING ("wedding_id" = current_wedding_id()
         AND "wedding_id" IN (SELECT event_staff_wedding_ids()) AND "deleted_at" IS NULL);
CREATE POLICY "guests_event_staff_update" ON "guests" FOR UPDATE TO kore_event_staff
  USING ("wedding_id" = current_wedding_id()
         AND "wedding_id" IN (SELECT event_staff_wedding_ids()) AND "deleted_at" IS NULL)
  WITH CHECK ("wedding_id" = current_wedding_id()
              AND "wedding_id" IN (SELECT event_staff_wedding_ids()) AND "deleted_at" IS NULL);
CREATE POLICY "parties_event_staff_select" ON "parties" FOR SELECT TO kore_event_staff
  USING ("wedding_id" = current_wedding_id()
         AND "wedding_id" IN (SELECT event_staff_wedding_ids()) AND "deleted_at" IS NULL);
CREATE POLICY "seating_tables_event_staff_select" ON "seating_tables" FOR SELECT
  TO kore_event_staff
  USING ("wedding_id" = current_wedding_id()
         AND "wedding_id" IN (SELECT event_staff_wedding_ids()) AND "deleted_at" IS NULL);
