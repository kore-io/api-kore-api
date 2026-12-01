-- Os informados no Ver como o casal (card 78, PR 6a-b; Presentes informados
-- RN08; decisão 385).

-- O suporte não lê o valor, a mensagem nem quem assinou, nem pelo banco; também
-- não a assinatura do envio, que se refaz a partir deles.
REVOKE SELECT ON "declared_gifts" FROM kore_support;
GRANT SELECT ("id", "created_at", "updated_at", "wedding_id", "gift_id", "gift_title", "party_id",
              "withdrawn_at", "hidden_at", "hidden_by_user_id")
  ON "declared_gifts" TO kore_support;

-- As 3 colunas voltam só à sessão de um Admin, no casamento da sessão.
CREATE FUNCTION support_declared_gift_details(p_ids uuid[])
  RETURNS TABLE (id uuid, amount_cents integer, message text, signed_by_guest_id uuid)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT d.id, d.amount_cents, d.message, d.signed_by_guest_id
    FROM public.declared_gifts d
    WHERE public.support_session_is_admin()
      AND d.wedding_id = public.current_wedding_id() AND d.id = ANY (p_ids)
  $$;

GRANT SELECT ON "declared_gifts" TO kore_rls;
ALTER FUNCTION support_declared_gift_details(uuid[]) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION support_declared_gift_details(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION support_declared_gift_details(uuid[]) TO kore_support;
