-- A mesa e o QR do grupo no site (Mesa e QR do grupo no site RN02 a RN07;
-- decisões 405 a 407). CREATE OR REPLACE: dono e grants ficam.

-- O link do grupo: mais a data e o fuso, para a janela do evento (RN07).
CREATE OR REPLACE FUNCTION public.site_party_by_token(token text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT jsonb_build_object(
      'weddingId', w.id,
      'slug', w.slug,
      'status', w.status,
      'siteState', public.wedding_site_state(w.id),
      'partyId', p.id,
      'partyName', p.name,
      'linkVersion', p.link_version,
      'eventDate', w.event_date,
      'timezone', w.timezone
    )
    FROM public.parties p
    JOIN public.weddings w ON w.id = p.wedding_id
    WHERE p.link_token = token AND p.deleted_at IS NULL
  $function$;

-- O recorte do grupo ganha as chaves e quem dele marcou Vou, com a mesa de cada
-- um (RN03). Com a chave da mesa desligada, o nome da mesa não sai do banco.
-- Nunca outro grupo; vaga sem nome e lixeira ficam fora.
CREATE OR REPLACE FUNCTION public.site_party_view(wedding uuid, party uuid, version integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT jsonb_build_object(
      'partyName', p.name,
      'contactWhatsapp', w.contact_whatsapp,
      'contactEmail', w.contact_email,
      'venues', (
        SELECT coalesce(c.content -> 'venues', '[]'::jsonb)
        FROM public.sections s
        JOIN public.section_contents c ON c.section_id = s.id AND c.locale = 'pt-BR'
        WHERE s.wedding_id = w.id AND s.type = 'ceremony'
      ),
      'showTableOnSite', w.show_table_on_site,
      'showQrOnSite', w.show_qr_on_site,
      'eventDate', w.event_date,
      'eventTimezone', w.timezone,
      'confirmed', (
        SELECT coalesce(jsonb_agg(
          jsonb_build_object(
            'name', g.name,
            'table', CASE WHEN w.show_table_on_site THEN t.name END
          ) ORDER BY g.joined_party_at, g.id), '[]'::jsonb)
        FROM public.guests g
        LEFT JOIN public.seating_tables t
          ON t.wedding_id = g.wedding_id AND t.id = g.seating_table_id AND t.deleted_at IS NULL
        WHERE g.wedding_id = w.id AND g.party_id = p.id AND g.deleted_at IS NULL
          AND g.rsvp_status = 'confirmed' AND g.name IS NOT NULL
      )
    )
    FROM public.parties p
    JOIN public.weddings w ON w.id = p.wedding_id
    WHERE p.id = site_party_view.party AND p.wedding_id = site_party_view.wedding
      AND p.deleted_at IS NULL
      AND p.link_version = site_party_view.version
      AND public.wedding_site_state(w.id) = 'live'
  $function$;

-- O token para o QR da entrada (RN05 e RN06): o kore_party não lê o link_token.
-- Só do grupo do cookie (casamento, versão do link, fora da lixeira), com o site
-- no ar, a chave ligada e alguém confirmado. A janela é da aplicação.
CREATE FUNCTION site_party_entry_token(wedding uuid, party uuid, version integer) RETURNS text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT p.link_token
    FROM public.parties p
    JOIN public.weddings w ON w.id = p.wedding_id
    WHERE p.id = site_party_entry_token.party AND p.wedding_id = site_party_entry_token.wedding
      AND p.deleted_at IS NULL
      AND p.link_version = site_party_entry_token.version
      AND w.show_qr_on_site
      AND public.wedding_site_state(w.id) = 'live'
      AND EXISTS (
        SELECT 1 FROM public.guests g
        WHERE g.wedding_id = w.id AND g.party_id = p.id AND g.deleted_at IS NULL
          AND g.rsvp_status = 'confirmed' AND g.name IS NOT NULL
      )
  $$;
ALTER FUNCTION site_party_entry_token(uuid, uuid, integer) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION site_party_entry_token(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_party_entry_token(uuid, uuid, integer) TO kore_app;
