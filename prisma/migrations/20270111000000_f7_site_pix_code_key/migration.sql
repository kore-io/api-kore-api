-- A chave cifrada só sai com o presente na lista (card 78; Presentes no site e
-- Código Pix RN07; sugestão 4 da revisão do 5b): sem o presente, a resposta é
-- GIFT_NOT_FOUND, e o cifrado não precisa sair do banco. O resto é a função de
-- antes; o dono e o EXECUTE continuam.
CREATE OR REPLACE FUNCTION site_gift_pix_payload(p_slug citext, p_gift uuid, p_now timestamptz)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH wedding AS (
      SELECT w.id, w.timezone
      FROM public.weddings w
      WHERE w.slug = p_slug AND public.wedding_site_state(w.id) = 'live'
    ),
    gift AS (
      SELECT g.wedding_id, g.kind, g.amount_cents
      FROM wedding
      JOIN public.gifts g ON g.wedding_id = wedding.id AND g.id = p_gift
      JOIN public.sections s
        ON s.wedding_id = g.wedding_id AND s.type = 'gifts' AND s.enabled
      WHERE g.deleted_at IS NULL AND g.closed_at IS NULL
    )
    SELECT jsonb_build_object(
      'weddingId', wedding.id,
      'timezone', wedding.timezone,
      'gift', (SELECT jsonb_build_object('kind', gift.kind, 'amountCents', gift.amount_cents)
               FROM gift),
      -- A troca cuja hora chegou vale sobre a antiga.
      'key', (
        SELECT jsonb_build_object('keyEncrypted', k.key_encrypted,
                                  'holderName', k.holder_name, 'city', k.city)
        FROM gift
        JOIN public.pix_keys k ON k.wedding_id = gift.wedding_id
        WHERE k.status = 'active'
           OR (k.status = 'pending_activation' AND k.active_from <= p_now)
        ORDER BY (k.status = 'pending_activation') DESC
        LIMIT 1
      )
    )
    FROM wedding
  $$;
