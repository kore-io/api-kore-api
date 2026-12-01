-- O código Pix de um presente no site (card 78, PR 5b; Presentes no site e
-- Código Pix RN07; Chave Pix do casal RN07 e RN16; decisões 375, T4, e 379).

-- Uma leitura só, para a chave e o presente não mudarem no meio: com o site no
-- ar (pela wedding_site_state), o casamento, o presente (só o que está na lista:
-- seção ligada, aberto e fora da lixeira) e a chave em vigor, cifrada. Fora do
-- ar, no rascunho ou no endereço que não existe, nada. É o único caminho do
-- site até a chave cifrada.
CREATE FUNCTION site_gift_pix_payload(p_slug citext, p_gift uuid, p_now timestamptz)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'weddingId', w.id,
      'timezone', w.timezone,
      'gift', (
        SELECT jsonb_build_object('kind', g.kind, 'amountCents', g.amount_cents)
        FROM public.gifts g
        JOIN public.sections s
          ON s.wedding_id = g.wedding_id AND s.type = 'gifts' AND s.enabled
        WHERE g.wedding_id = w.id AND g.id = p_gift
          AND g.deleted_at IS NULL AND g.closed_at IS NULL
      ),
      -- A troca cuja hora chegou vale sobre a antiga.
      'key', (
        SELECT jsonb_build_object('keyEncrypted', k.key_encrypted,
                                  'holderName', k.holder_name, 'city', k.city)
        FROM public.pix_keys k
        WHERE k.wedding_id = w.id
          AND (k.status = 'active'
               OR (k.status = 'pending_activation' AND k.active_from <= p_now))
        ORDER BY (k.status = 'pending_activation') DESC
        LIMIT 1
      )
    )
    FROM public.weddings w
    WHERE w.slug = p_slug AND public.wedding_site_state(w.id) = 'live'
  $$;

ALTER FUNCTION site_gift_pix_payload(citext, uuid, timestamptz) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION site_gift_pix_payload(citext, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_gift_pix_payload(citext, uuid, timestamptz) TO kore_app;
