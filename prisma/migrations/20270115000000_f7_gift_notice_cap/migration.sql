-- O teto da notificação dos presentes (card 78, PR 7; decisão 409(2)): a não
-- lida guarda as 50 entradas mais novas, e o `count` é o total de avisos ativos.
-- Quem soma passa o teto; o Desfazer e o pedido do titular ainda acertam a conta
-- de um aviso que já saiu do payload.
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
        SET payload = (
              SELECT coalesce(jsonb_agg(t.e ORDER BY t.ord), '[]'::jsonb)
              FROM jsonb_array_elements(n.payload || jsonb_build_array(entry))
                   WITH ORDINALITY AS t(e, ord)
              WHERE t.ord > jsonb_array_length(n.payload) + 1 - 50),
            count = n.count + 1,
            updated_at = excluded.updated_at
        WHERE NOT (n.payload @> jsonb_build_array(jsonb_build_object('declaredGiftId', d.id)))
      RETURNING n.user_id
    )
    SELECT coalesce(array_agg(user_id), '{}') INTO recipients FROM written;
    RETURN recipients;
  END
  $$;

-- Tira avisos de todas as notificações do casamento, também das lidas. O aviso
-- que já saiu do payload pelo teto entra na conta pelo dia em que nasceu: é da
-- notificação que começou antes dele e da qual a próxima ainda não tinha
-- começado. A que fica sem aviso nenhum é apagada. Não muda a hora das outras.
-- Só entram na conta os avisos ativos: o desfeito antes já saiu dela, exceto o
-- que o Desfazer acabou de desfazer (`p_withdrawn_now`). Quem apaga os avisos
-- chama antes, para o aviso ainda existir.
DROP FUNCTION gift_notifications_forget(uuid, uuid[]);
CREATE FUNCTION gift_notifications_forget(p_wedding uuid, p_declarations uuid[],
                                          p_withdrawn_now boolean DEFAULT false)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    n public.notifications%ROWTYPE;
    in_payload integer;
    dropped integer;
    remaining integer;
  BEGIN
    FOR n IN
      SELECT * FROM public.notifications
      WHERE wedding_id = p_wedding AND type = 'gift'
      FOR UPDATE
    LOOP
      SELECT count(*) INTO in_payload FROM jsonb_array_elements(n.payload) AS e
      WHERE (e->>'declaredGiftId')::uuid = ANY (p_declarations);
      dropped := 0;
      IF n.count > jsonb_array_length(n.payload) THEN
        SELECT least(count(*), n.count - jsonb_array_length(n.payload)) INTO dropped
        FROM public.declared_gifts d
        WHERE d.wedding_id = p_wedding AND d.id = ANY (p_declarations)
          AND (d.withdrawn_at IS NULL OR p_withdrawn_now)
          AND d.created_at >= n.created_at
          AND d.created_at < coalesce((
                SELECT min(o.created_at) FROM public.notifications o
                WHERE o.user_id = n.user_id AND o.wedding_id = n.wedding_id
                  AND o.type = 'gift' AND o.created_at > n.created_at), 'infinity')
          AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(n.payload) AS e
                WHERE (e->>'declaredGiftId')::uuid = d.id);
      END IF;
      CONTINUE WHEN in_payload = 0 AND dropped = 0;
      remaining := n.count - in_payload - dropped;
      IF remaining <= 0 THEN
        DELETE FROM public.notifications WHERE id = n.id;
      ELSE
        UPDATE public.notifications SET
          payload = (
            SELECT coalesce(jsonb_agg(t.e ORDER BY t.ord), '[]'::jsonb)
            FROM jsonb_array_elements(n.payload) WITH ORDINALITY AS t(e, ord)
            WHERE (t.e->>'declaredGiftId')::uuid <> ALL (p_declarations)),
          count = remaining
        WHERE id = n.id;
      END IF;
    END LOOP;
  END
  $$;

CREATE OR REPLACE FUNCTION withdraw_gift_notification(p_declaration uuid) RETURNS void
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
      public.current_wedding_id(), ARRAY[p_declaration], true);
  END
  $$;

ALTER FUNCTION gift_notifications_forget(uuid, uuid[], boolean) OWNER TO kore_rls;
REVOKE ALL ON FUNCTION gift_notifications_forget(uuid, uuid[], boolean) FROM PUBLIC;
-- O pedido do titular (RN13) apaga os avisos pela conexão do backoffice.
GRANT EXECUTE ON FUNCTION gift_notifications_forget(uuid, uuid[], boolean) TO kore_backoffice;
