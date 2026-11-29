-- A seção Presentes (card 78, PR 4a; Lista de presentes RN08; Seções RN01;
-- decisões 375, D5, 379 e 380): nasce desligada, depois da FAQ, no cadastro e
-- nos casamentos que já existem, com o conteúdo pt-BR vazio. A posição 7 fica
-- para a galeria.

-- Substitui a função da F2 (20261112100000_site) com a seção nova.
CREATE OR REPLACE FUNCTION create_wedding_sections(wedding uuid) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    s record;
    section uuid;
  BEGIN
    FOR s IN
      SELECT * FROM (VALUES
        ('story'::section_type, 1, false, 'Nossa história', '{"text": "", "imageIds": []}'::jsonb),
        ('countdown', 2, true, NULL, '{}'),
        ('ceremony', 3, true, 'Cerimônia & Recepção', '{"venues": []}'),
        ('lodging', 4, false, 'Hospedagem e transporte', '{"text": ""}'),
        ('dress_code', 5, false, 'Dress code', '{"text": "", "imageId": null}'),
        ('faq', 6, false, 'Perguntas frequentes', '{"items": []}'),
        ('gifts', 8, false, 'Presentes', '{}')
      ) AS v(type, position, enabled, title, content)
    LOOP
      section := gen_random_uuid();
      INSERT INTO public.sections (id, wedding_id, type, position, enabled, title, updated_at)
        VALUES (section, wedding, s.type, s.position, s.enabled, s.title, now());
      INSERT INTO public.section_contents (id, wedding_id, section_id, locale, content, updated_at)
        VALUES (gen_random_uuid(), wedding, section, 'pt-BR', s.content, now());
    END LOOP;
  END
  $$;

-- Os casamentos que já existem (menos a lápide): só a seção que falta. Desligada,
-- o site publicado não muda.
WITH added AS (
  INSERT INTO sections (id, wedding_id, type, position, enabled, title, updated_at)
  SELECT gen_random_uuid(), w.id, 'gifts', 8, false, 'Presentes', now()
  FROM weddings w
  WHERE w.status <> 'purged'
    AND NOT EXISTS (SELECT 1 FROM sections s WHERE s.wedding_id = w.id AND s.type = 'gifts')
  RETURNING id, wedding_id
)
INSERT INTO section_contents (id, wedding_id, section_id, locale, content, updated_at)
SELECT gen_random_uuid(), wedding_id, id, 'pt-BR', '{}', now() FROM added;
