-- Os presentes no site (card 78, PR 5a; Presentes no site e Código Pix RN01,
-- RN02, RN04 e RN09; Chave Pix do casal RN07; decisões 375, D5 e D11, e 379).

-- A seção e a lista pelo casamento, numa leitura, só com o site no ar (pela
-- wedding_site_state); fora dele, nada. Sem a chave, o titular e o código: só se
-- há chave em vigor (a ativa, ou a troca cuja hora chegou). A lista só vem com a
-- seção ligada e a chave: os abertos, fora da lixeira, na ordem, com a foto
-- pronta.
CREATE FUNCTION site_gift_list(p_wedding uuid, p_now timestamptz) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH section AS (
      SELECT s.enabled, s.title,
             EXISTS (SELECT 1 FROM public.pix_keys k
                     WHERE k.wedding_id = s.wedding_id
                       AND (k.status = 'active'
                            OR (k.status = 'pending_activation' AND k.active_from <= p_now)))
               AS has_key
      FROM public.sections s
      WHERE s.wedding_id = p_wedding AND s.type = 'gifts'
        AND public.wedding_site_state(p_wedding) = 'live'
    ),
    listed AS (
      SELECT g.id, g.kind, g.title, g.description, g.amount_cents, g.suggested_amounts_cents,
             g.position, i.storage_key, i.thumb_key, i.width, i.height
      FROM public.gifts g
      LEFT JOIN public.site_images i
        ON i.wedding_id = g.wedding_id AND i.id = g.image_id AND i.status = 'ready'
      WHERE g.wedding_id = p_wedding AND g.deleted_at IS NULL AND g.closed_at IS NULL
    )
    SELECT jsonb_build_object(
      'enabled', section.enabled,
      'title', section.title,
      'hasKey', section.has_key,
      'items', CASE WHEN section.enabled AND section.has_key THEN
        (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'id', l.id,
            'kind', l.kind,
            'title', l.title,
            'description', l.description,
            'amountCents', l.amount_cents,
            'suggestedAmountsCents', l.suggested_amounts_cents,
            'image', CASE WHEN l.storage_key IS NULL THEN NULL ELSE jsonb_build_object(
              'storageKey', l.storage_key, 'thumbKey', l.thumb_key,
              'width', l.width, 'height', l.height) END
          ) ORDER BY l.position, l.id), '[]'::jsonb)
         FROM listed l)
        ELSE '[]'::jsonb END)
    FROM section
  $$;

GRANT SELECT ON "gifts" TO kore_rls;
ALTER FUNCTION site_gift_list(uuid, timestamptz) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION site_gift_list(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_gift_list(uuid, timestamptz) TO kore_app;
