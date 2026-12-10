-- O slug no contexto da equipe (decisão 459(4)): o aparelho recusa o QR de
-- outro casamento antes de chamar a API. A equipe não lê o casamento por
-- tabela; o resto da função é o da 20270201000000, e o dono e os grants ficam.
CREATE OR REPLACE FUNCTION event_staff_context() RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'status', w.status,
      'eventDate', w.event_date,
      'timezone', w.timezone,
      'publishedAt', w.published_at,
      'slug', w.slug
    )
    FROM public.weddings w
    WHERE w.id = public.current_wedding_id()
      AND w.id IN (SELECT public.event_staff_wedding_ids())
  $$;
