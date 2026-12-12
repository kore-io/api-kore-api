-- A lápide e o convite aceito por quem saiu (Conta RN11; decisão 501(6)): apaga o endereço mesmo
-- quando o convite foi mandado a outro que não o da conta. Igual à de 20270305100000 fora do
-- trecho dos convites.
CREATE OR REPLACE FUNCTION tombstone_account(p_request uuid, p_now timestamptz) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_user uuid;
    v_emails text[];
    v_pattern text;
  BEGIN
    SELECT r.user_id INTO v_user FROM public.account_deletion_requests r
    WHERE r.id = p_request AND r.status = 'waiting_lock';
    IF v_user IS NULL THEN RETURN; END IF;
    -- Só os endereços que foram dela: o da conta e os das trocas que ela confirmou. O que a
    -- troca só pediu (a API responde 202 a qualquer endereço) nunca foi provado dela, e um
    -- endereço velho que hoje é o e-mail de outra conta é dessa conta.
    SELECT array_agg(DISTINCT lower(e)) INTO v_emails FROM (
      SELECT u.email::text AS e FROM public.users u WHERE u.id = v_user
      UNION ALL SELECT c.old_email::text FROM public.email_changes c WHERE c.user_id = v_user
      UNION ALL SELECT c.new_email::text FROM public.email_changes c WHERE c.user_id = v_user) x
    WHERE e IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.users o
                      WHERE o.id <> v_user AND lower(o.email::text) = lower(x.e))
      -- Um endereço que aparece na troca de e-mail de outra conta também foi dela.
      AND NOT EXISTS (SELECT 1 FROM public.email_changes o
                      WHERE o.user_id <> v_user
                        AND (lower(o.old_email::text) = lower(x.e)
                             OR lower(o.new_email::text) = lower(x.e)));
    -- Sem endereço só dela (todos são de outra conta), as varreduras por endereço não pegam
    -- nada; o apagamento por user_id e a lápide seguem sempre.
    v_emails := coalesce(v_emails, '{}');

    DELETE FROM public.login_challenges WHERE lower(email::text) = ANY (v_emails);
    DELETE FROM public.email_change_requests WHERE user_id = v_user;
    DELETE FROM public.email_changes WHERE user_id = v_user;
    -- O convite que ela recebeu e não aceitou perde o endereço (cai). O que ela aceitou perde
    -- também, seja qual for o endereço: foi ela quem o usou (501(6)). O aceito por outra conta
    -- é da outra conta, e fica.
    DELETE FROM public.access_invitations
    WHERE lower(email::text) = ANY (v_emails) AND accepted_at IS NULL;
    UPDATE public.access_invitations SET email = NULL, accepted_for_email = NULL
    WHERE accepted_by_user_id = v_user AND accepted_at IS NOT NULL AND kind = 'couple';
    DELETE FROM public.access_invitations
    WHERE accepted_by_user_id = v_user AND accepted_at IS NOT NULL AND kind <> 'couple';
    DELETE FROM public.event_staff_accesses
    WHERE user_id = v_user
       OR (user_id IS NULL AND lower(email::text) = ANY (v_emails));
    -- Só os casamentos dela (os marcados já foram expurgados; os de que saiu, a etapa 1 travou).
    UPDATE public.weddings SET contact_email = NULL, updated_at = now()
    WHERE lower(contact_email::text) = ANY (v_emails)
      AND id IN (SELECT m.wedding_id FROM public.memberships m WHERE m.user_id = v_user);

    -- O endereço inteiro, com borda: `ana.x@` não pode comer o `joana.x@` de outra pessoa.
    SELECT '(?<![A-Za-z0-9._%+-])(' || string_agg(
             regexp_replace(e, '([\\^$.|?*+()\[\]{}])', '\\\1', 'g'), '|') ||
           ')(?![A-Za-z0-9_%+-]|\.[A-Za-z0-9])'
    INTO v_pattern FROM unnest(v_emails) AS e;
    UPDATE public.application_logs
    SET data = regexp_replace(data::text, v_pattern, '[excluído]', 'gi')::jsonb
    WHERE data IS NOT NULL AND data::text ~* v_pattern;
    -- O nome da assessoria dela também sai do log da troca (484(14)); o log fica.
    UPDATE public.application_logs
    SET data = jsonb_set(jsonb_set(data, '{from}', '"[excluído]"'), '{to}', '"[excluído]"')
    WHERE action = 'planner.credit_name_changed' AND data ? 'from'
      AND entity_id = ANY (SELECT id::text FROM public.referrers WHERE user_id = v_user);
    UPDATE public.alerts
    SET data = regexp_replace(data::text, v_pattern, '[excluído]', 'gi')::jsonb
    WHERE data IS NOT NULL AND data::text ~* v_pattern;

    -- O nome da assessoria de que ela era a única dona sai também (484(14)); havendo outro
    -- membro ativo, o nome fica e o caso vai ao orquestrador.
    UPDATE public.organizations o SET name = '[excluído]'
    WHERE EXISTS (SELECT 1 FROM public.organization_members m
                  WHERE m.organization_id = o.id AND m.user_id = v_user AND m.role = 'owner')
      AND NOT EXISTS (SELECT 1 FROM public.organization_members m
                      WHERE m.organization_id = o.id AND m.removed_at IS NULL);
    UPDATE public.planners SET credit_name = NULL, phone = NULL, whatsapp = NULL,
      updated_at = now()
    WHERE referrer_id IN (SELECT id FROM public.referrers WHERE user_id = v_user);
    UPDATE public.users
    SET email = NULL, name = NULL, avatar_key = NULL, updated_at = now()
    WHERE id = v_user;
    -- O motivo do pedido do Admin registra o canal e o e-mail de quem escreveu (RN18), que pode
    -- não ser o da conta; nesse texto e no log do pedido, nenhum endereço fica, fora o do Kore.
    UPDATE public.application_logs
    SET data = jsonb_set(data, '{reason}', to_jsonb(public.scrub_email_addresses(data->>'reason')))
    WHERE entity_id = v_user::text
      AND action = 'user.deletion_requested' AND data ? 'reason'
      AND jsonb_typeof(data->'reason') = 'string';
    UPDATE public.account_deletion_requests
    SET status = 'completed', completed_at = p_now, hold_kind = NULL, hold_until = NULL,
        reason = public.scrub_email_addresses(reason)
    WHERE id = p_request;
  END
  $$;
