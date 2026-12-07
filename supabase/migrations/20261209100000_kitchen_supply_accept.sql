-- Task 359: the kitchen accepts a request, and neither side changes things behind the other's back.
--
--   * Accepting is optional. An accepted request is still 'waiting' underneath (so an app that has not
--     updated keeps working); the branch can no longer change or cancel it.
--   * Sending or accepting a request the branch has changed since it was read is refused.
--   * A send the kitchen corrects reads as changed to the branch, and one it had already checked
--     comes back to be checked again, however old.
--
-- Needs 20261207100000_kitchen_delivery_check.sql first. Idempotent: safe to run twice.

ALTER TABLE public.kitchen_supply_requests ADD COLUMN IF NOT EXISTS accepted_at timestamptz;
ALTER TABLE public.kitchen_supply_requests ADD COLUMN IF NOT EXISTS accepted_by text;

-- Whether the branch had checked this send before it was corrected (or has checked it as it stands).
CREATE OR REPLACE FUNCTION public.kitchen_send_checked_before(p_entry_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH RECURSIVE back AS (
    SELECT e.id, e.replaces_id FROM public.kitchen_entries e WHERE e.id = p_entry_id
    UNION ALL
    SELECT e.id, e.replaces_id FROM public.kitchen_entries e JOIN back b ON e.id = b.replaces_id
  )
  SELECT EXISTS (SELECT 1 FROM public.kitchen_delivery_checks c JOIN back b ON c.entry_id = b.id OR c.corrected_entry_id = b.id);
$$;

CREATE OR REPLACE FUNCTION public.kitchen_delivery_json(p_entry public.kitchen_entries, p_money boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_check   public.kitchen_delivery_checks%ROWTYPE;
  v_request uuid := public.kitchen_send_request_id(p_entry.id);
  v_outlet  uuid;
  v_lines   jsonb;
  v_change  bigint;
  v_first   timestamptz;
BEGIN
  SELECT * INTO v_check FROM public.kitchen_delivery_checks c
   WHERE c.tenant_id = p_entry.tenant_id AND (c.entry_id = p_entry.id OR c.corrected_entry_id = p_entry.id) LIMIT 1;
  v_outlet := coalesce(v_check.outlet_id, public.kitchen_send_outlet(p_entry));

  -- Task 359: when the goods first went, however often the send has been corrected since.
  WITH RECURSIVE back AS (
    SELECT e.id, e.replaces_id, e.created_at FROM public.kitchen_entries e WHERE e.id = p_entry.id
    UNION ALL
    SELECT e.id, e.replaces_id, e.created_at FROM public.kitchen_entries e JOIN back b ON e.id = b.replaces_id
  )
  SELECT min(back.created_at) INTO v_first FROM back;

  WITH went AS (
    SELECT l.item_id, l.sent_qty AS sent, l.received_qty AS received
      FROM public.kitchen_delivery_check_lines l WHERE l.check_id = v_check.id
    UNION ALL
    SELECT l.item_id, sum(l.qty), NULL::numeric
      FROM public.kitchen_entry_lines l WHERE l.entry_id = p_entry.id AND v_check.id IS NULL
     GROUP BY l.item_id
  ), asked AS (
    SELECT s.item_id, s.qty FROM public.kitchen_supply_lines s WHERE s.request_id = v_request
  ), together AS (
    SELECT coalesce(w.item_id, a.item_id) AS item_id, a.qty AS asked, w.sent, w.received
      FROM went w FULL JOIN asked a ON a.item_id = w.item_id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('item_id', t.item_id, 'name', i.name, 'unit', i.unit,
           'asked', t.asked, 'sent', t.sent, 'received', t.received) ORDER BY i.name), '[]'::jsonb)
    INTO v_lines
    FROM together t JOIN public.kitchen_items i ON i.id = t.item_id;

  IF p_money AND v_check.id IS NOT NULL THEN
    SELECT coalesce(sum(round((l.received_qty - l.sent_qty)
             * coalesce((SELECT e.price_paise FROM public.kitchen_entry_lines e
                          WHERE e.entry_id = v_check.entry_id AND e.item_id = l.item_id LIMIT 1), 0))), 0)::bigint
      INTO v_change
      FROM public.kitchen_delivery_check_lines l WHERE l.check_id = v_check.id;
  END IF;

  RETURN jsonb_build_object(
    'entry_id', p_entry.id,
    'check_id', v_check.id,
    'outlet_id', v_outlet,
    'outlet_name', coalesce((SELECT b.name FROM public.branches b WHERE b.id = v_outlet), 'Branch'),
    'entry_date', p_entry.entry_date,
    'sent_at', coalesce(v_first, p_entry.created_at),
    -- Corrected by the kitchen and not checked since: when, and whether an earlier check was dropped.
    'changed_at', CASE WHEN v_check.id IS NULL AND p_entry.replaces_id IS NOT NULL THEN p_entry.created_at END,
    'recheck', v_check.id IS NULL AND public.kitchen_send_checked_before(p_entry.id),
    'from_request', v_request IS NOT NULL,
    'status', coalesce(v_check.status, 'unchecked'),
    'reason', v_check.note,
    'checked_by', v_check.checked_by,
    'checked_at', v_check.checked_at,
    'decided_by', v_check.decided_by,
    'decided_at', v_check.decided_at,
    'change_paise', v_change,
    'lines', v_lines);
END $$;

-- As in 20261207100000_kitchen_delivery_check.sql, plus who accepted it and when.
CREATE OR REPLACE FUNCTION public.kitchen_supply_json(p_request public.kitchen_supply_requests)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'id', p_request.id,
    'outlet_id', p_request.outlet_id,
    'outlet_name', (SELECT b.name FROM public.branches b WHERE b.id = p_request.outlet_id),
    'status', p_request.status,
    'note', p_request.note,
    'requested_by', p_request.requested_by,
    'created_at', p_request.created_at,
    'updated_at', p_request.updated_at,
    'accepted_at', p_request.accepted_at,
    'accepted_by', p_request.accepted_by,
    'closed_by', p_request.closed_by,
    'closed_at', p_request.closed_at,
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('item_id', l.item_id, 'name', i.name, 'unit', i.unit, 'qty', l.qty) ORDER BY i.name)
      FROM public.kitchen_supply_lines l JOIN public.kitchen_items i ON i.id = l.item_id
     WHERE l.request_id = p_request.id), '[]'::jsonb),
    'delivery', (SELECT public.kitchen_delivery_json(e, false) FROM public.kitchen_entries e
      WHERE p_request.entry_id IS NOT NULL AND e.id = public.kitchen_send_latest(p_request.entry_id)));
$$;

-- As before, but an accepted request can no longer be changed.
CREATE OR REPLACE FUNCTION public.kitchen_supply_save(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tenant  uuid := nullif(p->>'tenant_id', '')::uuid;
  v_outlet  uuid := nullif(p->>'branch_id', '')::uuid;
  v_id      uuid := nullif(p->>'id', '')::uuid;
  v_key     text := p->>'request_key';
  v_note    text := nullif(btrim(coalesce(p->>'note', '')), '');
  v_kitchen uuid;
  v_request public.kitchen_supply_requests%ROWTYPE;
  v_line    jsonb;
  v_item    uuid;
  v_qty     numeric;
BEGIN
  IF v_tenant IS NULL OR v_outlet IS NULL OR NOT public.kitchen_supply_outlet_ok(v_tenant, v_outlet) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  IF v_key IS NULL OR length(v_key) NOT BETWEEN 12 AND 80 OR length(coalesce(v_note, '')) > 200
     OR p->'lines' IS NULL OR jsonb_typeof(p->'lines') <> 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023';
  END IF;
  v_kitchen := public.kitchen_supply_kitchen(v_tenant);
  IF v_kitchen IS NULL THEN RAISE EXCEPTION 'SUPPLY_NO_KITCHEN' USING ERRCODE = 'P0001'; END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.kitchen_supply_requests (tenant_id, branch_id, outlet_id, note, request_key, requested_by_id, requested_by)
    VALUES (v_tenant, v_kitchen, v_outlet, v_note, v_key, public.kitchen_staff_id(), public.kitchen_actor_name())
    ON CONFLICT (tenant_id, outlet_id, request_key) DO NOTHING
    RETURNING * INTO v_request;
    IF NOT FOUND THEN
      SELECT * INTO v_request FROM public.kitchen_supply_requests
       WHERE tenant_id = v_tenant AND outlet_id = v_outlet AND request_key = v_key;
      RETURN public.kitchen_supply_json(v_request);
    END IF;
  ELSE
    SELECT * INTO v_request FROM public.kitchen_supply_requests
     WHERE id = v_id AND tenant_id = v_tenant AND outlet_id = v_outlet FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023'; END IF;
    IF v_request.status <> 'waiting' THEN RAISE EXCEPTION 'SUPPLY_CLOSED' USING ERRCODE = 'P0001'; END IF;
    -- Task 359: once the kitchen has accepted, extras go as a new request.
    IF v_request.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'SUPPLY_ACCEPTED' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.kitchen_supply_requests SET note = v_note, updated_at = now() WHERE id = v_request.id RETURNING * INTO v_request;
    DELETE FROM public.kitchen_supply_lines WHERE request_id = v_request.id;
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p->'lines') LOOP
    v_item := nullif(v_line->>'item_id', '')::uuid;
    v_qty := nullif(v_line->>'qty', '')::numeric;
    IF v_item IS NULL OR v_qty IS NULL OR v_qty <= 0 OR v_qty > 100000
       OR NOT EXISTS (SELECT 1 FROM public.kitchen_items i WHERE i.id = v_item AND i.tenant_id = v_tenant AND i.branch_id = v_kitchen AND i.is_active)
       OR EXISTS (SELECT 1 FROM public.kitchen_supply_lines l WHERE l.request_id = v_request.id AND l.item_id = v_item) THEN
      RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.kitchen_supply_lines (tenant_id, branch_id, request_id, item_id, qty)
    VALUES (v_tenant, v_kitchen, v_request.id, v_item, v_qty);
  END LOOP;
  RETURN public.kitchen_supply_json(v_request);
END $$;

-- As before, but an accepted request can no longer be cancelled.
CREATE OR REPLACE FUNCTION public.kitchen_supply_cancel(p_tenant_id uuid, p_branch_id uuid, p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_request public.kitchen_supply_requests%ROWTYPE;
BEGIN
  IF NOT public.kitchen_supply_outlet_ok(p_tenant_id, p_branch_id) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_request FROM public.kitchen_supply_requests
   WHERE id = p_request_id AND tenant_id = p_tenant_id AND outlet_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023'; END IF;
  IF v_request.status <> 'waiting' THEN RAISE EXCEPTION 'SUPPLY_CLOSED' USING ERRCODE = 'P0001'; END IF;
  -- Task 359: once the kitchen has accepted, extras go as a new request.
  IF v_request.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'SUPPLY_ACCEPTED' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.kitchen_supply_requests SET status = 'cancelled', closed_by = public.kitchen_actor_name(), closed_at = now(), updated_at = now()
   WHERE id = v_request.id RETURNING * INTO v_request;
  RETURN public.kitchen_supply_json(v_request);
END $$;

-- The kitchen takes the request on. p_seen_updated_at is the request as the kitchen is looking at it.
CREATE OR REPLACE FUNCTION public.kitchen_supply_accept(p_tenant_id uuid, p_branch_id uuid, p_request_id uuid, p_seen_updated_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_request public.kitchen_supply_requests%ROWTYPE;
BEGIN
  IF NOT coalesce(public.kitchen_can_use(p_tenant_id, p_branch_id) AND public.kitchen_can(p_tenant_id, p_branch_id, 'entries.send'), false) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_request FROM public.kitchen_supply_requests
   WHERE id = p_request_id AND tenant_id = p_tenant_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023'; END IF;
  IF v_request.status <> 'waiting' THEN RAISE EXCEPTION 'SUPPLY_CLOSED' USING ERRCODE = 'P0001'; END IF;
  IF v_request.accepted_at IS NULL THEN
    IF p_seen_updated_at IS NOT NULL AND v_request.updated_at <> p_seen_updated_at THEN
      RAISE EXCEPTION 'SUPPLY_CHANGED' USING ERRCODE = 'P0001';
    END IF;
    -- updated_at is left alone: it says when the branch last changed the request.
    UPDATE public.kitchen_supply_requests SET accepted_at = now(), accepted_by = public.kitchen_actor_name()
     WHERE id = v_request.id AND tenant_id = p_tenant_id AND branch_id = p_branch_id RETURNING * INTO v_request;
  END IF;
  RETURN public.kitchen_supply_json(v_request);
END $$;

-- As in 20261207100000_kitchen_delivery_check.sql, plus refusing a request changed since it was read.
CREATE OR REPLACE FUNCTION public.kitchen_supply_send(p_request_id uuid, p jsonb)
RETURNS public.kitchen_entries
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tenant  uuid := public.auth_tenant_id();
  v_branch  uuid := nullif(p->>'branch_id', '')::uuid;
  v_request public.kitchen_supply_requests%ROWTYPE;
  v_entry   public.kitchen_entries%ROWTYPE;
BEGIN
  IF v_tenant IS NULL OR v_branch IS NULL
     OR NOT coalesce(public.kitchen_can_use(v_tenant, v_branch) AND public.kitchen_can(v_tenant, v_branch, 'entries.send'), false) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  IF p->>'type' IS DISTINCT FROM 'sent' THEN
    RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023';
  END IF;
  -- Held until the send is saved, so a second phone waits and then finds it answered.
  SELECT * INTO v_request FROM public.kitchen_supply_requests
   WHERE id = p_request_id AND tenant_id = v_tenant AND branch_id = v_branch FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023'; END IF;
  IF v_request.status <> 'waiting' THEN RAISE EXCEPTION 'SUPPLY_CLOSED' USING ERRCODE = 'P0001'; END IF;

  -- Task 359: the slip was filled from the request as it was read; if the branch has changed it
  -- since, nothing is sent. An older app sends no time and is not stopped.
  IF nullif(p->>'seen_updated_at', '') IS NOT NULL AND v_request.updated_at <> (p->>'seen_updated_at')::timestamptz THEN
    RAISE EXCEPTION 'SUPPLY_CHANGED' USING ERRCODE = 'P0001';
  END IF;

  -- Every check on a send (items, rates, locked days, stock) is the ordinary one.
  SELECT * INTO v_entry FROM public.kitchen_post_entry(p - 'seen_updated_at');

  UPDATE public.kitchen_supply_requests
     SET status = 'sent', entry_id = v_entry.id, closed_by = public.kitchen_actor_name(), closed_at = now(), updated_at = now()
   WHERE id = v_request.id AND tenant_id = v_tenant AND branch_id = v_branch;
  RETURN v_entry;
END $$;

-- As before, plus a corrected send that had been checked, whatever its age.
CREATE OR REPLACE FUNCTION public.kitchen_delivery_mine(p_tenant_id uuid, p_branch_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_kitchen uuid;
  v_today   date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NOT public.kitchen_supply_outlet_ok(p_tenant_id, p_branch_id) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  v_kitchen := public.kitchen_supply_kitchen(p_tenant_id);
  RETURN coalesce((
    SELECT jsonb_agg(public.kitchen_delivery_json(d, false) ORDER BY d.entry_date DESC, d.created_at DESC)
      FROM public.kitchen_entries d
     WHERE d.id IN (
       SELECT e.id FROM public.kitchen_entries e
        WHERE e.tenant_id = p_tenant_id AND e.branch_id = v_kitchen AND e.type = 'sent' AND e.entry_date >= v_today - 60
          AND (e.voided_at IS NULL OR EXISTS (SELECT 1 FROM public.kitchen_delivery_checks c
                WHERE c.entry_id = e.id AND c.status = 'accepted' AND c.corrected_entry_id IS NULL))
          AND (e.entry_date >= v_today - 7 OR EXISTS (SELECT 1 FROM public.kitchen_delivery_checks c
                WHERE c.entry_id = e.id OR c.corrected_entry_id = e.id)
               OR (e.replaces_id IS NOT NULL AND public.kitchen_send_checked_before(e.id)))
          AND public.kitchen_send_outlet(e) = p_branch_id
        ORDER BY e.entry_date DESC, e.created_at DESC
        LIMIT 30)), '[]'::jsonb);
END $$;

-- As before, plus a dropped check may be redone after the seven days.
CREATE OR REPLACE FUNCTION public.kitchen_delivery_check(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tenant   uuid := nullif(p->>'tenant_id', '')::uuid;
  v_outlet   uuid := nullif(p->>'branch_id', '')::uuid;
  v_entry_id uuid := nullif(p->>'entry_id', '')::uuid;
  v_note     text := nullif(btrim(coalesce(p->>'note', '')), '');
  v_today    date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_kitchen  uuid;
  v_entry    public.kitchen_entries%ROWTYPE;
  v_check    public.kitchen_delivery_checks%ROWTYPE;
  v_items    integer;
  v_given    integer;
  v_matched  integer;
  v_differs  boolean;
BEGIN
  IF v_tenant IS NULL OR v_outlet IS NULL OR NOT public.kitchen_supply_outlet_ok(v_tenant, v_outlet) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  v_kitchen := public.kitchen_supply_kitchen(v_tenant);
  -- Held so the kitchen cannot correct the send while it is being checked.
  SELECT * INTO v_entry FROM public.kitchen_entries
   WHERE id = v_entry_id AND tenant_id = v_tenant AND branch_id = v_kitchen AND type = 'sent' FOR UPDATE;
  IF NOT FOUND OR public.kitchen_send_outlet(v_entry) IS DISTINCT FROM v_outlet THEN
    RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_check FROM public.kitchen_delivery_checks c
   WHERE c.tenant_id = v_tenant AND (c.entry_id = v_entry.id OR c.corrected_entry_id = v_entry.id) FOR UPDATE;
  IF v_check.id IS NOT NULL AND v_check.status IN ('accepted', 'rejected') THEN
    RAISE EXCEPTION 'DELIVERY_DECIDED' USING ERRCODE = 'P0001';
  END IF;
  IF v_entry.voided_at IS NOT NULL OR (v_check.id IS NULL AND v_entry.entry_date < v_today - 7
      AND NOT public.kitchen_send_checked_before(v_entry.id)) THEN
    RAISE EXCEPTION 'DELIVERY_CHANGED' USING ERRCODE = 'P0001';
  END IF;
  IF p->'lines' IS NULL OR jsonb_typeof(p->'lines') <> 'array' OR length(coalesce(v_note, '')) > 200 THEN
    RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023';
  END IF;

  -- One quantity for every item sent, and nothing else.
  SELECT count(DISTINCT l.item_id) INTO v_items FROM public.kitchen_entry_lines l WHERE l.entry_id = v_entry.id;
  WITH given AS (
    SELECT nullif(x->>'item_id', '')::uuid AS item_id, nullif(x->>'received_qty', '')::numeric AS qty
      FROM jsonb_array_elements(p->'lines') x
  ), sent AS (
    SELECT l.item_id, sum(l.qty) AS qty FROM public.kitchen_entry_lines l WHERE l.entry_id = v_entry.id GROUP BY l.item_id
  )
  SELECT (SELECT count(*) FROM given), count(DISTINCT s.item_id), coalesce(bool_or(round(g.qty, 3) <> s.qty), false)
    INTO v_given, v_matched, v_differs
    FROM sent s JOIN given g ON g.item_id = s.item_id AND g.qty >= 0 AND g.qty <= 100000;
  IF v_given <> v_items OR v_matched <> v_items OR (v_differs AND v_note IS NULL) THEN
    RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.kitchen_delivery_checks (tenant_id, branch_id, outlet_id, entry_id, status, note, checked_by)
  VALUES (v_tenant, v_kitchen, v_outlet, v_entry.id, CASE WHEN v_differs THEN 'waiting' ELSE 'matched' END,
          CASE WHEN v_differs THEN v_note END, public.kitchen_actor_name())
  ON CONFLICT (entry_id) DO UPDATE SET status = excluded.status, note = excluded.note, checked_by = excluded.checked_by, checked_at = now()
  RETURNING * INTO v_check;

  DELETE FROM public.kitchen_delivery_check_lines WHERE check_id = v_check.id;
  INSERT INTO public.kitchen_delivery_check_lines (tenant_id, branch_id, check_id, item_id, sent_qty, received_qty)
  SELECT v_tenant, v_kitchen, v_check.id, s.item_id, s.qty, round(nullif(x->>'received_qty', '')::numeric, 3)
    FROM (SELECT l.item_id, sum(l.qty) AS qty FROM public.kitchen_entry_lines l WHERE l.entry_id = v_entry.id GROUP BY l.item_id) s
    JOIN jsonb_array_elements(p->'lines') x ON nullif(x->>'item_id', '')::uuid = s.item_id;
  RETURN public.kitchen_delivery_json(v_entry, false);
END $$;

-- One send as the branch sees it, so the kitchen is told before correcting one already checked.
CREATE OR REPLACE FUNCTION public.kitchen_delivery_of(p_tenant_id uuid, p_branch_id uuid, p_entry_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(public.kitchen_can_use(p_tenant_id, p_branch_id), false) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT public.kitchen_delivery_json(e, false) FROM public.kitchen_entries e
           WHERE e.id = p_entry_id AND e.tenant_id = p_tenant_id AND e.branch_id = p_branch_id AND e.type = 'sent' AND e.voided_at IS NULL);
END $$;

-- ── Who may call what ────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.kitchen_send_checked_before(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kitchen_send_checked_before(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.kitchen_supply_accept(uuid, uuid, uuid, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_delivery_of(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_accept(uuid, uuid, uuid, timestamptz) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_delivery_of(uuid, uuid, uuid) TO authenticated, service_role;
