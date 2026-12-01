-- O aviso da central não entra duas vezes (card 78, PR 7; sugestão 1 da revisão
-- do 6b): chamada outra vez para o mesmo aviso, a função não duplica a entrada
-- nem devolve a pessoa como destinatária (o e-mail e o push não saem de novo).
CREATE OR REPLACE FUNCTION notify_gift(p_declaration uuid, p_notification_ids uuid[])
  RETURNS uuid[]
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    d public.declared_gifts%ROWTYPE;
    entry jsonb;
    recipients uuid[];
  BEGIN
    SELECT * INTO d FROM public.declared_gifts
    WHERE id = p_declaration
      AND party_id = public.current_party_id()
      AND wedding_id = public.current_wedding_id()
      AND withdrawn_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'notify_gift: aviso fora do grupo da transação';
    END IF;
    entry := jsonb_build_object(
      'declaredGiftId', d.id,
      'partyId', d.party_id,
      'name', (SELECT name FROM public.parties WHERE id = d.party_id),
      'amountCents', d.amount_cents,
      'giftTitle', d.gift_title,
      'at', to_char(d.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

    WITH owners AS (
      SELECT m.user_id, row_number() OVER (ORDER BY m.user_id) AS n
      FROM public.memberships m
      WHERE m.wedding_id = d.wedding_id AND m.role = 'owner' AND m.removed_at IS NULL
    ), written AS (
      INSERT INTO public.notifications AS n
        (id, user_id, wedding_id, type, group_key, count, payload, created_at, updated_at)
      SELECT p_notification_ids[o.n], o.user_id, d.wedding_id, 'gift',
             'gift:' || d.wedding_id, 1, jsonb_build_array(entry), d.created_at, d.created_at
      FROM owners o
      ON CONFLICT (user_id, group_key) WHERE read_at IS NULL DO UPDATE
        SET payload = n.payload || jsonb_build_array(entry),
            count = jsonb_array_length(n.payload) + 1,
            updated_at = excluded.updated_at
        WHERE NOT (n.payload @> jsonb_build_array(jsonb_build_object('declaredGiftId', d.id)))
      RETURNING n.user_id
    )
    SELECT coalesce(array_agg(user_id), '{}') INTO recipients FROM written;
    RETURN recipients;
  END
  $$;
