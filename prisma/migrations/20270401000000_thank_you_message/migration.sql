-- Agradecimento do Pós-evento (RN01, RN07 e RN13; decisões 473 e 484(8)).

-- O texto do casal; nulo = o texto padrão do Kore. Até 600 caracteres, nunca vazio.
ALTER TABLE "weddings" ADD COLUMN "thank_you_message" text;
ALTER TABLE "weddings" ADD CONSTRAINT "chk_weddings_thank_you_message"
  CHECK (char_length("thank_you_message") BETWEEN 1 AND 600);
-- A lápide (RN13): CHECK próprio, sem recriar os outros (Peneira M4).
ALTER TABLE "weddings" ADD CONSTRAINT "chk_weddings_thank_you_tombstone"
  CHECK ("status" <> 'purged' OR "thank_you_message" IS NULL);
GRANT UPDATE ("thank_you_message") ON "weddings" TO kore_app;

-- O site pelo endereço ganha o texto. CREATE OR REPLACE: dono e grants ficam.
CREATE OR REPLACE FUNCTION public.site_public_by_slug(candidate citext)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT CASE
      WHEN public.wedding_site_state(w.id) = 'live' THEN jsonb_build_object(
        'status', w.status,
        'weddingId', w.id,
        'slug', w.slug,
        'eventDate', w.event_date,
        'city', w.city,
        'state', w.state,
        'timezone', w.timezone,
        'fontPairKey', w.font_pair_key,
        'primaryColor', w.primary_color,
        'accentColor', w.accent_color,
        'backgroundMode', w.background_mode,
        'coverImageId', w.cover_image_id,
        -- Nulo = o texto do Kore. Se ele sai na resposta (só depois da festa), a
        -- aplicação decide, pelo relógio dela (RN03).
        'thankYouMessage', w.thank_you_message,
        -- Assinatura da assessoria (Assinatura RN01 e RN02): a mesma regra das
        -- quatro leituras, na wedding_planner_credit.
        'plannerCredit', public.wedding_planner_credit(w.id),
        'partners', (
          SELECT coalesce(jsonb_agg(p.display_name ORDER BY p.slot), '[]'::jsonb)
          FROM public.partners p WHERE p.wedding_id = w.id
        ),
        -- Só as seções ligadas da F2, na ordem fixa, com o conteúdo pt-BR. Da
        -- Cerimônia & Recepção, só a quantidade de locais.
        'sections', (
          SELECT coalesce(jsonb_agg(jsonb_build_object(
            'type', s.type,
            'title', s.title,
            'content', CASE
              WHEN s.type = 'ceremony'
                THEN jsonb_build_object('venueCount', jsonb_array_length(coalesce(c.content -> 'venues', '[]'::jsonb)))
              ELSE c.content
            END
          ) ORDER BY s.position), '[]'::jsonb)
          FROM public.sections s
          JOIN public.section_contents c ON c.section_id = s.id AND c.locale = 'pt-BR'
          WHERE s.wedding_id = w.id AND s.enabled
            AND s.type IN ('story', 'countdown', 'ceremony', 'lodging', 'dress_code', 'faq')
        ),
        -- As imagens prontas do casamento (até 40): o site resolve os ids da
        -- capa e das seções e ignora o que não estiver aqui.
        'images', (
          SELECT coalesce(jsonb_agg(jsonb_build_object(
            'id', i.id,
            'storageKey', i.storage_key,
            'thumbKey', i.thumb_key,
            'ogKey', i.og_key,
            'width', i.width,
            'height', i.height
          )), '[]'::jsonb)
          FROM public.site_images i WHERE i.wedding_id = w.id AND i.status = 'ready'
        )
      )
      -- Fora do ar: só o status e o estado, sem dado do casal (RN08).
      ELSE jsonb_build_object('status', w.status, 'siteState', public.wedding_site_state(w.id))
    END
    FROM public.weddings w
    WHERE w.slug = candidate
  $function$;
