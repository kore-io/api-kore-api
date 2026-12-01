-- Presentes informados pelo grupo (card 78, PR 6a; Presentes informados RN02 e
-- RN05; decisões 375 e 379).

-- Se o presente está na lista (seção ligada, aberto e fora da lixeira) para o
-- grupo da transação, o título dele e se há chave Pix em vigor. O grupo não lê
-- a seção nem a chave; fora da lista, nulo. Só o casamento da transação: o
-- estado do site é conferido pela party_transaction_context.
CREATE FUNCTION party_listed_gift(p_gift uuid, p_now timestamptz) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'title', g.title,
      'hasKey', EXISTS (
        SELECT 1 FROM public.pix_keys k
        WHERE k.wedding_id = g.wedding_id
          AND (k.status = 'active'
               OR (k.status = 'pending_activation' AND k.active_from <= p_now))))
    FROM public.gifts g
    JOIN public.sections s
      ON s.wedding_id = g.wedding_id AND s.type = 'gifts' AND s.enabled
    WHERE public.current_party_id() IS NOT NULL
      AND g.wedding_id = public.current_wedding_id() AND g.id = p_gift
      AND g.deleted_at IS NULL AND g.closed_at IS NULL
  $$;

ALTER FUNCTION party_listed_gift(uuid, timestamptz) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION party_listed_gift(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION party_listed_gift(uuid, timestamptz) TO kore_party;
