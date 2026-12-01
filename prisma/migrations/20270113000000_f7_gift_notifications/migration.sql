-- Os presentes informados na central das pessoas donas (card 78, PR 6b;
-- Presentes informados RN10 e RN13; decisões 375, D12, 379 e 380). A entrada é
-- por aviso, e o número é o de avisos ativos.

-- O aviso do grupo da transação nasce ou soma na notificação não lida de cada
-- pessoa dona (um id por dona; até 2). Devolve quem recebeu.
CREATE FUNCTION notify_gift(p_declaration uuid, p_notification_ids uuid[]) RETURNS uuid[]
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
      RETURNING n.user_id
    )
    SELECT coalesce(array_agg(user_id), '{}') INTO recipients FROM written;
    RETURN recipients;
  END
  $$;

-- Tira avisos de todas as notificações do casamento, também das lidas; a que
-- fica vazia é apagada. Não muda a hora (nem a ordem) das que ficam.
CREATE FUNCTION gift_notifications_forget(p_wedding uuid, p_declarations uuid[]) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    DELETE FROM public.notifications n
    WHERE n.wedding_id = p_wedding AND n.type = 'gift'
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(n.payload) AS e
        WHERE (e->>'declaredGiftId')::uuid <> ALL (p_declarations));
    WITH kept AS (
      SELECT n.id, jsonb_agg(t.e ORDER BY t.ordinality) AS payload
      FROM public.notifications n,
           jsonb_array_elements(n.payload) WITH ORDINALITY AS t(e, ordinality)
      WHERE n.wedding_id = p_wedding AND n.type = 'gift'
        AND (t.e->>'declaredGiftId')::uuid <> ALL (p_declarations)
      GROUP BY n.id
    )
    UPDATE public.notifications n
    SET payload = kept.payload, count = jsonb_array_length(kept.payload)
    FROM kept
    WHERE n.id = kept.id AND jsonb_array_length(n.payload) <> jsonb_array_length(kept.payload);
  END
  $$;

-- O Desfazer do grupo da transação (RN05 e RN10): só o aviso dele, já desfeito.
CREATE FUNCTION withdraw_gift_notification(p_declaration uuid) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM public.declared_gifts
      WHERE id = p_declaration
        AND party_id = public.current_party_id()
        AND wedding_id = public.current_wedding_id()
        AND withdrawn_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'withdraw_gift_notification: aviso fora do grupo da transação';
    END IF;
    PERFORM public.gift_notifications_forget(
      public.current_wedding_id(), ARRAY[p_declaration]);
  END
  $$;

GRANT DELETE ON "notifications" TO kore_rls;
ALTER FUNCTION notify_gift(uuid, uuid[]) OWNER TO kore_rls;
ALTER FUNCTION gift_notifications_forget(uuid, uuid[]) OWNER TO kore_rls;
ALTER FUNCTION withdraw_gift_notification(uuid) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION notify_gift(uuid, uuid[]),
  gift_notifications_forget(uuid, uuid[]), withdraw_gift_notification(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notify_gift(uuid, uuid[]), withdraw_gift_notification(uuid) TO kore_party;
-- O pedido do titular (RN13) apaga os avisos pela conexão do backoffice.
GRANT EXECUTE ON FUNCTION gift_notifications_forget(uuid, uuid[]) TO kore_backoffice;
