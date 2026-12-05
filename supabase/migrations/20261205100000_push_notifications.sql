-- Task 349: phone notifications. The app records each phone's push address; an hourly job works out
-- who needs telling and posts the alerts to Expo's push service (pg_net). India time throughout:
--   23:00, 00:00, 01:00, 02:00  a branch that has sent no supply request since noon is reminded
--   02:00                       the owners get one list of the branches still missing
--   09:00                       the kitchen: items at or under a quarter of their last count
--   10:00                       the owners: bills that have now been unpaid for 30 days
--   11:00                       the kitchen: branches with nothing sent to them today
-- Messages carry names and counts only, never amounts: they show on a locked phone.
-- The tables are closed to the app; it registers and removes a phone through functions.
-- Idempotent: safe to run twice.

CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE TABLE IF NOT EXISTS public.push_devices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  branch_id    uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  auth_user_id uuid NOT NULL,
  token        text NOT NULL UNIQUE CHECK (token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,100}\]$'),
  platform     text NOT NULL CHECK (platform IN ('ios', 'android')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_devices_user_idx ON public.push_devices (auth_user_id);
CREATE INDEX IF NOT EXISTS push_devices_scope_idx ON public.push_devices (tenant_id, branch_id);

-- What was sent; the key stops the same alert going twice.
CREATE TABLE IF NOT EXISTS public.push_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL,
  branch_id  uuid NOT NULL,
  kind       text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  title      text NOT NULL,
  body       text NOT NULL,
  tokens     text[] NOT NULL,
  request_id bigint,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_log_unchecked_idx ON public.push_log (created_at) WHERE checked_at IS NULL;

-- Bills already reported as 30 days unpaid, so each is mentioned once.
CREATE TABLE IF NOT EXISTS public.push_overdue_alerted (
  tenant_id  uuid NOT NULL,
  branch_id  uuid NOT NULL,
  entry_id   uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, branch_id, entry_id)
);

ALTER TABLE public.push_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_overdue_alerted ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_devices, public.push_log, public.push_overdue_alerted FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.push_devices, public.push_log, public.push_overdue_alerted TO service_role;

-- ── The app's side ───────────────────────────────────────────────────────────

-- This phone belongs to whoever is signed in on it now.
CREATE OR REPLACE FUNCTION public.push_register(p_tenant_id uuid, p_branch_id uuid, p_token text, p_platform text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.auth_can_access_branch(p_tenant_id, p_branch_id), false) THEN
    RAISE EXCEPTION 'PUSH_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  IF p_token IS NULL OR p_token !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,100}\]$' OR p_platform IS NULL OR p_platform NOT IN ('ios', 'android') THEN
    RAISE EXCEPTION 'PUSH_INVALID' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.push_devices (tenant_id, branch_id, auth_user_id, token, platform)
  VALUES (p_tenant_id, p_branch_id, auth.uid(), p_token, p_platform)
  ON CONFLICT (token) DO UPDATE SET tenant_id = excluded.tenant_id, branch_id = excluded.branch_id,
    auth_user_id = excluded.auth_user_id, platform = excluded.platform, updated_at = now();
  -- Old phones of one login do not pile up.
  DELETE FROM public.push_devices d WHERE d.auth_user_id = auth.uid() AND d.id NOT IN (
    SELECT k.id FROM public.push_devices k WHERE k.auth_user_id = auth.uid() ORDER BY k.updated_at DESC LIMIT 10);
END $$;

CREATE OR REPLACE FUNCTION public.push_unregister(p_tenant_id uuid, p_branch_id uuid, p_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.auth_can_access_branch(p_tenant_id, p_branch_id), false) THEN
    RAISE EXCEPTION 'PUSH_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.push_devices WHERE token = p_token AND auth_user_id = auth.uid();
END $$;

-- ── The job's side (never callable from the app) ─────────────────────────────

-- The phones of a tenant's staff with one of these roles, by the staff record as it is now, so a
-- login that has been switched off or moved stops or follows at once.
CREATE OR REPLACE FUNCTION public.push_tokens(p_tenant_id uuid, p_roles text[], p_branch_id uuid DEFAULT NULL)
RETURNS text[] LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(array_agg(d.token ORDER BY d.token), '{}'::text[])
    FROM public.push_devices d
    CROSS JOIN LATERAL (
      SELECT s.tenant_id, s.branch_id, s.role::text AS role FROM public.staff s
       WHERE s.auth_user_id = d.auth_user_id AND s.status = 'active' AND s.deleted_at IS NULL
       ORDER BY s.created_at LIMIT 1) st
   WHERE st.tenant_id = p_tenant_id AND st.role = ANY (p_roles) AND (p_branch_id IS NULL OR st.branch_id = p_branch_id);
$$;

-- "A, B, C and 2 more"
CREATE OR REPLACE FUNCTION public.push_names(p_names text[])
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT array_to_string(p_names[1:5], ', ')
    || CASE WHEN coalesce(array_length(p_names, 1), 0) > 5 THEN ' and ' || (array_length(p_names, 1) - 5) || ' more' ELSE '' END;
$$;

-- One alert to a set of phones. Returns how many it was posted to; nothing if the key was used.
CREATE OR REPLACE FUNCTION public.push_send(p_tenant_id uuid, p_branch_id uuid, p_kind text, p_key text,
  p_title text, p_body text, p_screen text, p_tokens text[])
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_from integer := 1; v_chunk text[]; v_log bigint; v_sent integer := 0;
BEGIN
  WHILE v_from <= coalesce(array_length(p_tokens, 1), 0) LOOP
    v_chunk := p_tokens[v_from : v_from + 99];
    v_log := NULL;
    INSERT INTO public.push_log (tenant_id, branch_id, kind, dedupe_key, title, body, tokens)
    VALUES (p_tenant_id, p_branch_id, p_kind, p_key || ':' || v_from, p_title, p_body, v_chunk)
    ON CONFLICT (dedupe_key) DO NOTHING RETURNING id INTO v_log;
    IF v_log IS NOT NULL THEN
      UPDATE public.push_log SET request_id = net.http_post(
        url := 'https://exp.host/--/api/v2/push/send',
        body := (SELECT jsonb_agg(jsonb_build_object('to', t.token, 'title', p_title, 'body', p_body, 'sound', 'default',
                   'channelId', 'default', 'data', jsonb_build_object('screen', p_screen)) ORDER BY t.n)
                 FROM unnest(v_chunk) WITH ORDINALITY AS t(token, n)),
        headers := jsonb_build_object('Content-Type', 'application/json', 'Accept', 'application/json'))
      WHERE id = v_log;
      v_sent := v_sent + array_length(v_chunk, 1);
    END IF;
    v_from := v_from + 100;
  END LOOP;
  RETURN v_sent;
END $$;

-- Phones the push service says are gone are forgotten; the log keeps three months.
CREATE OR REPLACE FUNCTION public.push_clean()
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_log record; v_content text; v_data jsonb;
BEGIN
  FOR v_log IN SELECT id, tokens, request_id, created_at FROM public.push_log WHERE checked_at IS NULL LOOP
    SELECT r.content INTO v_content FROM net._http_response r WHERE r.id = v_log.request_id;
    IF NOT FOUND AND v_log.created_at > now() - interval '1 day' THEN CONTINUE; END IF;
    BEGIN
      v_data := v_content::jsonb -> 'data';
      IF jsonb_typeof(v_data) = 'array' THEN
        DELETE FROM public.push_devices d USING jsonb_array_elements(v_data) WITH ORDINALITY AS t(ticket, n)
         WHERE t.ticket -> 'details' ->> 'error' = 'DeviceNotRegistered' AND d.token = v_log.tokens[t.n::integer];
      END IF;
    EXCEPTION WHEN invalid_text_representation THEN NULL;
    END;
    UPDATE public.push_log SET checked_at = now() WHERE id = v_log.id;
  END LOOP;
  DELETE FROM public.push_log WHERE created_at < now() - interval '90 days';
END $$;

-- The hourly job. p_now is the moment it works from, so a test can ask for any hour.
CREATE OR REPLACE FUNCTION public.push_run(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_local timestamp := p_now AT TIME ZONE 'Asia/Kolkata';
  v_hour integer := extract(hour FROM v_local)::integer;
  v_today date := v_local::date;
  -- The evening a night belongs to, and its noon: requests since then count for it.
  v_night date := (v_local - interval '12 hours')::date;
  v_since timestamptz := ((v_local - interval '12 hours')::date + time '12:00') AT TIME ZONE 'Asia/Kolkata';
  v_kitchen record;
  v_outlet record;
  v_names text[];
  v_count integer;
  v_sent integer;
  v_tokens text[];
  v_owner uuid;
  v_ids uuid[];
  v_result jsonb := '{}'::jsonb;
BEGIN
  PERFORM public.push_clean();

  -- One central kitchen per tenant, only where some phone is registered.
  FOR v_kitchen IN
    SELECT t.tenant_id, public.kitchen_supply_kitchen(t.tenant_id) AS branch_id
      FROM (SELECT DISTINCT d.tenant_id FROM public.push_devices d) t
  LOOP
    CONTINUE WHEN v_kitchen.branch_id IS NULL;

    IF v_hour IN (23, 0, 1, 2) THEN
      v_names := '{}';
      FOR v_outlet IN
        SELECT b.id, b.name FROM public.branches b
         WHERE b.tenant_id = v_kitchen.tenant_id AND b.is_active AND coalesce(b.branch_type, '') NOT IN ('CENTRAL_KITCHEN', 'WAREHOUSE')
           AND NOT EXISTS (SELECT 1 FROM public.kitchen_supply_requests r
             WHERE r.tenant_id = b.tenant_id AND r.outlet_id = b.id AND r.status <> 'cancelled'
               AND r.created_at >= v_since AND r.created_at <= p_now)
         ORDER BY b.name
      LOOP
        v_names := v_names || v_outlet.name::text;
        v_sent := public.push_send(v_kitchen.tenant_id, v_outlet.id, 'request', 'request:' || v_outlet.id || ':' || v_night || ':' || v_hour,
          'Send your stock request', v_outlet.name || ' has not sent tonight''s request to the kitchen.', 'supply',
          public.push_tokens(v_kitchen.tenant_id, ARRAY['admin', 'manager', 'cashier', 'kitchen'], v_outlet.id));
        v_result := jsonb_set(v_result, '{request}', to_jsonb(coalesce((v_result ->> 'request')::integer, 0) + v_sent));
      END LOOP;
      IF v_hour = 2 AND array_length(v_names, 1) > 0 THEN
        v_sent := public.push_send(v_kitchen.tenant_id, v_kitchen.branch_id, 'request_summary', 'request-summary:' || v_kitchen.tenant_id || ':' || v_night,
          'No stock request', 'Not sent: ' || public.push_names(v_names), 'kitchen-branches',
          public.push_tokens(v_kitchen.tenant_id, ARRAY['owner']));
        v_result := v_result || jsonb_build_object('request_summary', v_sent);
      END IF;

    ELSIF v_hour = 9 THEN
      SELECT array_agg(i.name::text ORDER BY i.name), count(*) INTO v_names, v_count
        FROM public.kitchen_items i
        JOIN (SELECT DISTINCT ON (e.item_id) e.item_id, e.qty FROM public.kitchen_entries e
               WHERE e.tenant_id = v_kitchen.tenant_id AND e.branch_id = v_kitchen.branch_id AND e.type = 'count'
                 AND e.voided_at IS NULL AND e.item_id IS NOT NULL AND e.qty IS NOT NULL
               ORDER BY e.item_id, e.entry_date DESC, e.created_at DESC) c ON c.item_id = i.id
       WHERE i.tenant_id = v_kitchen.tenant_id AND i.branch_id = v_kitchen.branch_id AND i.is_active
         -- As the Stock screen marks them: out, or at most a quarter of the last count.
         AND (i.stock <= 0 OR i.stock / nullif(greatest(c.qty, i.stock), 0) <= 0.25);
      IF v_count > 0 THEN
        v_sent := public.push_send(v_kitchen.tenant_id, v_kitchen.branch_id, 'low_stock', 'low-stock:' || v_kitchen.tenant_id || ':' || v_today,
          CASE WHEN v_count = 1 THEN '1 item low' ELSE v_count || ' items low' END, public.push_names(v_names), 'kitchen-stock',
          public.push_tokens(v_kitchen.tenant_id, ARRAY['kitchen'], v_kitchen.branch_id));
        v_result := v_result || jsonb_build_object('low_stock', v_sent);
      END IF;

    ELSIF v_hour = 10 THEN
      v_tokens := public.push_tokens(v_kitchen.tenant_id, ARRAY['owner']);
      CONTINUE WHEN coalesce(array_length(v_tokens, 1), 0) = 0;
      SELECT d.auth_user_id INTO v_owner FROM public.push_devices d WHERE d.token = ANY (v_tokens) LIMIT 1;
      -- What is still open is worked out by kitchen_party_dues (money not matched by hand clears
      -- the oldest first). It answers only a signed-in owner, so the job reads it as one, for this
      -- transaction only.
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
      SELECT array_agg(x.entry_id), array_agg(DISTINCT x.name) INTO v_ids, v_names
        FROM (SELECT d.entry_id, p.name::text AS name
                FROM public.kitchen_party_dues(v_kitchen.tenant_id, v_kitchen.branch_id) d
                JOIN public.kitchen_parties p ON p.id = d.party_id
               WHERE d.entry_id IS NOT NULL AND d.open_paise > 0 AND d.entry_date <= v_today - 30
                 AND NOT EXISTS (SELECT 1 FROM public.push_overdue_alerted a
                   WHERE a.tenant_id = v_kitchen.tenant_id AND a.branch_id = v_kitchen.branch_id AND a.entry_id = d.entry_id)) x;
      PERFORM set_config('request.jwt.claims', '', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      v_count := coalesce(array_length(v_ids, 1), 0);
      IF v_count > 0 THEN
        v_sent := public.push_send(v_kitchen.tenant_id, v_kitchen.branch_id, 'overdue', 'overdue:' || v_kitchen.tenant_id || ':' || v_today,
          CASE WHEN v_count = 1 THEN '1 bill unpaid for 30 days' ELSE v_count || ' bills unpaid for 30 days' END,
          public.push_names(v_names), 'kitchen-branches', v_tokens);
        IF v_sent > 0 THEN
          INSERT INTO public.push_overdue_alerted (tenant_id, branch_id, entry_id)
          SELECT v_kitchen.tenant_id, v_kitchen.branch_id, unnest(v_ids) ON CONFLICT DO NOTHING;
        END IF;
        v_result := v_result || jsonb_build_object('overdue', v_sent);
      END IF;

    ELSIF v_hour = 11 THEN
      SELECT array_agg(p.name::text ORDER BY p.name) INTO v_names
        FROM public.kitchen_parties p
       WHERE p.tenant_id = v_kitchen.tenant_id AND p.branch_id = v_kitchen.branch_id AND p.kind = 'branch' AND p.is_active
         AND NOT EXISTS (SELECT 1 FROM public.kitchen_entries e
           WHERE e.tenant_id = p.tenant_id AND e.branch_id = p.branch_id AND e.party_id = p.id AND e.type = 'sent'
             AND e.voided_at IS NULL AND e.entry_date = v_today);
      IF array_length(v_names, 1) > 0 THEN
        v_sent := public.push_send(v_kitchen.tenant_id, v_kitchen.branch_id, 'nothing_sent', 'nothing-sent:' || v_kitchen.tenant_id || ':' || v_today,
          'Nothing sent yet today', public.push_names(v_names), 'kitchen-send',
          public.push_tokens(v_kitchen.tenant_id, ARRAY['kitchen'], v_kitchen.branch_id));
        v_result := v_result || jsonb_build_object('nothing_sent', v_sent);
      END IF;
    END IF;
  END LOOP;
  RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.push_register(uuid, uuid, text, text), public.push_unregister(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.push_register(uuid, uuid, text, text), public.push_unregister(uuid, uuid, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.push_tokens(uuid, text[], uuid), public.push_names(text[]),
  public.push_send(uuid, uuid, text, text, text, text, text, text[]), public.push_clean(), public.push_run(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_tokens(uuid, text[], uuid), public.push_names(text[]),
  public.push_send(uuid, uuid, text, text, text, text, text, text[]), public.push_clean(), public.push_run(timestamptz) TO service_role;

-- Every hour on the half hour UTC, which is on the hour in India.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('grovit-push-notifications', '30 * * * *', 'SELECT public.push_run();');
  END IF;
END $$;
