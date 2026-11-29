-- A mesma chave em outra conta, no caminho inverso (card 78, PR 3c-b; Chave Pix
-- do casal RN13; Repasse RN03; decisões 244(5), 375, O1, e 379).

-- A chave de um indicador passa a valer com o hash de uma chave em vigor de
-- casamento: um alerta aberto por casamento, sem a chave e sem o hash. Roda
-- dentro da confirmação da primeira chave e da ativação da troca, que são as
-- escritas que a tornam ativa. Ninguém é barrado.
CREATE FUNCTION open_referrer_shared_pix_key_alerts() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    INSERT INTO public.alerts (id, created_at, type, status, wedding_id, entity_type, entity_id,
                               data)
    SELECT public.log_uuid_v7(), clock_timestamp(), 'pix_key_shared', 'open', k.wedding_id,
           'wedding', k.wedding_id::text,
           jsonb_build_object('source', 'referrer', 'referrerId', NEW.referrer_id)
    FROM public.pix_keys k
    WHERE k.key_hash = NEW.key_hash
      AND (k.status = 'active' OR (k.status = 'pending_activation' AND k.active_from <= now()))
    ON CONFLICT DO NOTHING;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION open_referrer_shared_pix_key_alerts() OWNER TO kore_rls;
REVOKE ALL ON FUNCTION open_referrer_shared_pix_key_alerts() FROM PUBLIC;

CREATE TRIGGER trg_referrer_pix_keys_shared
  AFTER UPDATE OF status ON referrer_pix_keys
  FOR EACH ROW
  WHEN (NEW.status = 'active' AND OLD.status IS DISTINCT FROM 'active')
  EXECUTE FUNCTION open_referrer_shared_pix_key_alerts();
