-- Task 383: two phone alerts about supply requests.
--   1. The moment a branch sends a new request, the kitchen's phones hear of it: "Request #65 from
--      Kolathur", with the item names. Names only, never amounts.
--   2. At 7 PM India time, every request that should have been sent by now and still waits is listed
--      to the kitchen's phones and the owners'. A request asked on a day is due the next day; one
--      asked before 6 AM belongs to the evening before, because the branches ask through the night.
-- Both use push_tokens / push_send of task 349, so only phones that signed in and registered hear.
-- A failure here never stops a request from being saved or the job from running.

CREATE OR REPLACE FUNCTION public.push_supply_requested()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_outlet text; v_names text[]; v_tokens text[];
BEGIN
  BEGIN
    IF NEW.status <> 'waiting' THEN RETURN NULL; END IF;
    v_tokens := public.push_tokens(NEW.tenant_id, ARRAY['kitchen'], NEW.branch_id);
    IF coalesce(array_length(v_tokens, 1), 0) = 0 THEN RETURN NULL; END IF;
    SELECT b.name::text INTO v_outlet FROM public.branches b WHERE b.id = NEW.outlet_id;
    SELECT array_agg(i.name::text ORDER BY i.name) INTO v_names
      FROM public.kitchen_supply_lines l JOIN public.kitchen_items i ON i.id = l.item_id WHERE l.request_id = NEW.id;
    IF coalesce(array_length(v_names, 1), 0) = 0 THEN RETURN NULL; END IF;
    PERFORM public.push_send(NEW.tenant_id, NEW.branch_id, 'supply_requested', 'requested:' || NEW.id,
      'Request' || coalesce(' #' || NEW.request_no, '') || ' from ' || coalesce(v_outlet, 'a branch'),
      public.push_names(v_names), 'kitchen-branches', v_tokens);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NULL;
END $$;

-- Deferred to the end of the save, when the lines of the request are in.
DROP TRIGGER IF EXISTS supply_requested_push ON public.kitchen_supply_requests;
CREATE CONSTRAINT TRIGGER supply_requested_push
  AFTER INSERT ON public.kitchen_supply_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.push_supply_requested();

CREATE OR REPLACE FUNCTION public.push_supply_unsent(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_local timestamp := p_now AT TIME ZONE 'Asia/Kolkata';
  v_today date := v_local::date;
  v_kitchen record;
  v_names text[];
  v_count integer;
  v_title text;
  v_sent integer;
  v_result jsonb := '{}'::jsonb;
BEGIN
  IF extract(hour FROM v_local)::integer <> 19 THEN RETURN v_result; END IF;
  FOR v_kitchen IN
    SELECT t.tenant_id, public.kitchen_supply_kitchen(t.tenant_id) AS branch_id
      FROM (SELECT DISTINCT d.tenant_id FROM public.push_devices d) t
  LOOP
    CONTINUE WHEN v_kitchen.branch_id IS NULL;
    SELECT array_agg((b.name::text || coalesce(' #' || r.request_no, '')) ORDER BY r.created_at), count(*) INTO v_names, v_count
      FROM public.kitchen_supply_requests r LEFT JOIN public.branches b ON b.id = r.outlet_id
     WHERE r.tenant_id = v_kitchen.tenant_id AND r.branch_id = v_kitchen.branch_id AND r.status = 'waiting'
       AND (((r.created_at AT TIME ZONE 'Asia/Kolkata') - interval '6 hours')::date + 1) <= v_today;
    CONTINUE WHEN coalesce(v_count, 0) = 0;
    v_title := CASE WHEN v_count = 1 THEN '1 request not sent' ELSE v_count || ' requests not sent' END;
    v_sent := public.push_send(v_kitchen.tenant_id, v_kitchen.branch_id, 'supply_unsent', 'supply-unsent:' || v_kitchen.tenant_id || ':' || v_today,
      v_title, public.push_names(v_names), 'kitchen-branches',
      public.push_tokens(v_kitchen.tenant_id, ARRAY['kitchen'], v_kitchen.branch_id));
    v_result := jsonb_set(v_result, '{kitchen}', to_jsonb(v_sent));
    v_sent := public.push_send(v_kitchen.tenant_id, v_kitchen.branch_id, 'supply_unsent_owner', 'supply-unsent-owner:' || v_kitchen.tenant_id || ':' || v_today,
      v_title, public.push_names(v_names), 'kitchen-branches',
      public.push_tokens(v_kitchen.tenant_id, ARRAY['owner']));
    v_result := jsonb_set(v_result, '{owner}', to_jsonb(v_sent));
  END LOOP;
  RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.push_supply_requested(), public.push_supply_unsent(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_supply_unsent(timestamptz) TO service_role;

-- Every hour, as the other alerts; it acts only at 7 PM India time.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('grovit-push-supply-unsent', '30 * * * *', 'SELECT public.push_supply_unsent();');
  END IF;
END $$;
