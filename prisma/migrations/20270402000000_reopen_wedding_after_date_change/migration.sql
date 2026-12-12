-- Data nova no futuro reabre o site (Agradecimento do Pós-evento RN12; B10).
-- O UpdateSiteBasics roda como kore_app, que não grava `status`: a volta a
-- `published` é por esta função, na mesma transação da troca da data.
GRANT UPDATE ("rsvp_deadline") ON "weddings" TO kore_rls;

-- Só num casamento em pós-evento da pessoa da sessão e com a data de hoje em
-- diante (o dia do casamento ainda é "published", como na rotina das 0h).
-- O prazo do RSVP já vencido é apagado. Devolve `{ clearedRsvpDeadline }`
-- (o prazo antigo, ou nulo) quando reabriu, e nenhuma linha quando não.
CREATE FUNCTION reopen_wedding_after_date_change(wedding uuid, today date,
                                                 changed_at timestamptz) RETURNS jsonb
  LANGUAGE sql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH target AS (
      SELECT w.id, w.rsvp_deadline AS previous_deadline
      FROM public.weddings w
      WHERE w.id = reopen_wedding_after_date_change.wedding
        AND w.status = 'post_event'
        AND w.event_date >= reopen_wedding_after_date_change.today
        AND w.id IN (SELECT public.active_wedding_ids())
      FOR UPDATE
    ), reopened AS (
      UPDATE public.weddings w
      SET status = 'published',
          rsvp_deadline = CASE
            WHEN t.previous_deadline < reopen_wedding_after_date_change.today THEN NULL
            ELSE w.rsvp_deadline END,
          updated_at = reopen_wedding_after_date_change.changed_at
      FROM target t
      WHERE w.id = t.id
      RETURNING t.previous_deadline,
                (t.previous_deadline < reopen_wedding_after_date_change.today) AS cleared
    )
    SELECT jsonb_build_object(
      'clearedRsvpDeadline',
      CASE WHEN cleared THEN to_char(previous_deadline, 'YYYY-MM-DD') END)
    FROM reopened
  $$;
ALTER FUNCTION reopen_wedding_after_date_change(uuid, date, timestamptz) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION reopen_wedding_after_date_change(uuid, date, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reopen_wedding_after_date_change(uuid, date, timestamptz) TO kore_app;

-- O aviso do texto com chave Pix (Agradecimento RN11) também sai quando quem salva
-- é a cerimonialista, que não é dona: uma política própria, só para esse tipo de
-- aviso, sem abrir a caixa de saída da chave Pix, que segue só das pessoas donas.
CREATE POLICY "pix_key_notices_pix_like_text_insert" ON "pix_key_notices" FOR INSERT
  WITH CHECK ("kind" = 'pix_like_text'
              AND "wedding_id" IN (SELECT active_wedding_ids())
              AND (current_wedding_id() IS NULL OR "wedding_id" = current_wedding_id())
              AND "sent_at" IS NULL AND "queued_at" IS NULL);
