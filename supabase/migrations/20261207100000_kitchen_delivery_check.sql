-- Task 351: a branch checks what arrived, and the kitchen approves any difference.
--
--   * The branch sees each send to it and enters what arrived. All as sent: recorded, nothing else
--     changes. Different: a reason is required and the kitchen decides.
--   * Accept corrects the send through the ordinary edit (stock, amount owed and any matched money
--     follow). Keep as sent changes nothing. Nothing moves until the kitchen decides.
--   * A send belongs to the branch whose request it answered, else to the one branch with the same
--     name as the kitchen's branch it was sent to.
--   * A request remembers the send that answered it, so Asked, Sent and Received read side by side.
--
-- The branch is never given a price or an amount. Needs 20261206100000_kitchen_supply_send.sql first.
-- Idempotent: safe to run twice.

ALTER TABLE public.kitchen_supply_requests
  ADD COLUMN IF NOT EXISTS entry_id uuid REFERENCES public.kitchen_entries(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS kitchen_supply_entry_idx ON public.kitchen_supply_requests (entry_id) WHERE entry_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.kitchen_delivery_checks (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL,
  branch_id          uuid NOT NULL REFERENCES public.branches(id),
  outlet_id          uuid NOT NULL REFERENCES public.branches(id),
  entry_id           uuid NOT NULL REFERENCES public.kitchen_entries(id) ON DELETE CASCADE,
  corrected_entry_id uuid REFERENCES public.kitchen_entries(id) ON DELETE SET NULL,
  status             text NOT NULL CHECK (status IN ('matched', 'waiting', 'accepted', 'rejected')),
  note               text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 200),
  checked_by         text NOT NULL,
  checked_at         timestamptz NOT NULL DEFAULT now(),
  decided_by         text,
  decided_at         timestamptz,
  CONSTRAINT kitchen_delivery_check_once UNIQUE (entry_id)
);
CREATE INDEX IF NOT EXISTS kitchen_delivery_kitchen_idx ON public.kitchen_delivery_checks (tenant_id, branch_id, status, checked_at);
CREATE INDEX IF NOT EXISTS kitchen_delivery_corrected_idx ON public.kitchen_delivery_checks (corrected_entry_id) WHERE corrected_entry_id IS NOT NULL;
ALTER TABLE public.kitchen_delivery_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kitchen_delivery_checks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kitchen_delivery_checks TO service_role;

CREATE TABLE IF NOT EXISTS public.kitchen_delivery_check_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  branch_id    uuid NOT NULL,
  check_id     uuid NOT NULL REFERENCES public.kitchen_delivery_checks(id) ON DELETE CASCADE,
  item_id      uuid NOT NULL REFERENCES public.kitchen_items(id),
  sent_qty     numeric(14,3) NOT NULL CHECK (sent_qty > 0),
  received_qty numeric(14,3) NOT NULL CHECK (received_qty >= 0 AND received_qty <= 100000),
  CONSTRAINT kitchen_delivery_item_once UNIQUE (check_id, item_id)
);
ALTER TABLE public.kitchen_delivery_check_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kitchen_delivery_check_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kitchen_delivery_check_lines TO service_role;

-- ── Helpers (not callable by the app) ────────────────────────────────────────

-- The request a send answered, even after the send was corrected.
CREATE OR REPLACE FUNCTION public.kitchen_send_request_id(p_entry_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH RECURSIVE chain AS (
    SELECT e.id, e.replaces_id FROM public.kitchen_entries e WHERE e.id = p_entry_id
    UNION ALL
    SELECT e.id, e.replaces_id FROM public.kitchen_entries e JOIN chain c ON e.id = c.replaces_id
  )
  SELECT r.id FROM public.kitchen_supply_requests r JOIN chain c ON r.entry_id = c.id LIMIT 1;
$$;

-- The send as it now stands: the live correction of it, or the one a branch's check emptied.
CREATE OR REPLACE FUNCTION public.kitchen_send_latest(p_entry_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH RECURSIVE chain AS (
    SELECT e.id, e.voided_at FROM public.kitchen_entries e WHERE e.id = p_entry_id
    UNION ALL
    SELECT e.id, e.voided_at FROM public.kitchen_entries e JOIN chain c ON e.replaces_id = c.id
  )
  SELECT coalesce(
    (SELECT c.id FROM chain c WHERE c.voided_at IS NULL LIMIT 1),
    (SELECT d.entry_id FROM public.kitchen_delivery_checks d JOIN chain c ON d.entry_id = c.id
      WHERE d.status = 'accepted' AND d.corrected_entry_id IS NULL LIMIT 1));
$$;

-- Which branch a send went to.
CREATE OR REPLACE FUNCTION public.kitchen_send_outlet(p_entry public.kitchen_entries)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT r.outlet_id FROM public.kitchen_supply_requests r WHERE r.id = public.kitchen_send_request_id(p_entry.id)),
    (SELECT CASE WHEN count(*) = 1 THEN min(b.id::text)::uuid END
       FROM public.kitchen_parties p
       JOIN public.branches b ON b.tenant_id = p.tenant_id AND lower(btrim(b.name)) = lower(btrim(p.name))
      WHERE p.id = p_entry.party_id AND p.tenant_id = p_entry.tenant_id AND p.kind = 'branch'
        AND b.is_active AND coalesce(b.branch_type, '') NOT IN ('CENTRAL_KITCHEN', 'WAREHOUSE')));
$$;

-- One delivery, line by line: asked (when it answered a request), sent and, once checked, received.
CREATE OR REPLACE FUNCTION public.kitchen_delivery_json(p_entry public.kitchen_entries, p_money boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_check   public.kitchen_delivery_checks%ROWTYPE;
  v_request uuid := public.kitchen_send_request_id(p_entry.id);
  v_outlet  uuid;
  v_lines   jsonb;
  v_change  bigint;
BEGIN
  SELECT * INTO v_check FROM public.kitchen_delivery_checks c
   WHERE c.tenant_id = p_entry.tenant_id AND (c.entry_id = p_entry.id OR c.corrected_entry_id = p_entry.id) LIMIT 1;
  v_outlet := coalesce(v_check.outlet_id, public.kitchen_send_outlet(p_entry));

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
    'sent_at', p_entry.created_at,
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

-- As in 20261204100000_kitchen_supply_requests.sql, plus the delivery that answered it.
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
    'closed_by', p_request.closed_by,
    'closed_at', p_request.closed_at,
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('item_id', l.item_id, 'name', i.name, 'unit', i.unit, 'qty', l.qty) ORDER BY i.name)
      FROM public.kitchen_supply_lines l JOIN public.kitchen_items i ON i.id = l.item_id
     WHERE l.request_id = p_request.id), '[]'::jsonb),
    'delivery', (SELECT public.kitchen_delivery_json(e, false) FROM public.kitchen_entries e
      WHERE p_request.entry_id IS NOT NULL AND e.id = public.kitchen_send_latest(p_request.entry_id)));
$$;

-- As in 20261206100000_kitchen_supply_send.sql, plus the request keeping hold of its send.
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

  -- Every check on a send (items, rates, locked days, stock) is the ordinary one.
  SELECT * INTO v_entry FROM public.kitchen_post_entry(p);

  UPDATE public.kitchen_supply_requests
     SET status = 'sent', entry_id = v_entry.id, closed_by = public.kitchen_actor_name(), closed_at = now(), updated_at = now()
   WHERE id = v_request.id AND tenant_id = v_tenant AND branch_id = v_branch;
  RETURN v_entry;
END $$;

-- ── The branch's side ────────────────────────────────────────────────────────

-- Deliveries to this branch: the last week's to check, and those already checked.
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
                WHERE c.entry_id = e.id OR c.corrected_entry_id = e.id))
          AND public.kitchen_send_outlet(e) = p_branch_id
        ORDER BY e.entry_date DESC, e.created_at DESC
        LIMIT 30)), '[]'::jsonb);
END $$;

-- p: tenant_id, branch_id (the branch), entry_id, note, lines [{item_id, received_qty}] for every item sent.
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
  IF v_entry.voided_at IS NOT NULL OR (v_check.id IS NULL AND v_entry.entry_date < v_today - 7) THEN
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

-- ── The kitchen's side ───────────────────────────────────────────────────────

-- Differences waiting for the kitchen, oldest first. Amounts only for logins that may see them.
CREATE OR REPLACE FUNCTION public.kitchen_delivery_pending(p_tenant_id uuid, p_branch_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_money boolean;
BEGIN
  IF NOT public.kitchen_can_use(p_tenant_id, p_branch_id) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  v_money := coalesce(public.kitchen_can(p_tenant_id, p_branch_id, 'amounts.view'), false);
  RETURN coalesce((
    SELECT jsonb_agg(public.kitchen_delivery_json(e, v_money) ORDER BY c.checked_at)
      FROM public.kitchen_delivery_checks c
      JOIN public.kitchen_entries e ON e.id = c.entry_id AND e.voided_at IS NULL
     WHERE c.tenant_id = p_tenant_id AND c.branch_id = p_branch_id AND c.status = 'waiting'), '[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.kitchen_delivery_decide(p_tenant_id uuid, p_branch_id uuid, p_check_id uuid, p_accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_check public.kitchen_delivery_checks%ROWTYPE;
  v_entry public.kitchen_entries%ROWTYPE;
  v_new   public.kitchen_entries%ROWTYPE;
  v_lines jsonb;
BEGIN
  IF NOT coalesce(public.kitchen_can_use(p_tenant_id, p_branch_id) AND public.kitchen_can(p_tenant_id, p_branch_id, 'entries.send'), false) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  IF p_accept IS NULL THEN RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023'; END IF;
  SELECT e.* INTO v_entry FROM public.kitchen_delivery_checks c JOIN public.kitchen_entries e ON e.id = c.entry_id
   WHERE c.id = p_check_id AND c.tenant_id = p_tenant_id AND c.branch_id = p_branch_id FOR UPDATE OF e;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_check FROM public.kitchen_delivery_checks
   WHERE id = p_check_id AND tenant_id = p_tenant_id AND branch_id = p_branch_id FOR UPDATE;
  IF v_check.status <> 'waiting' THEN RAISE EXCEPTION 'DELIVERY_DECIDED' USING ERRCODE = 'P0001'; END IF;
  IF v_entry.voided_at IS NOT NULL THEN RAISE EXCEPTION 'DELIVERY_CHANGED' USING ERRCODE = 'P0001'; END IF;

  IF p_accept THEN
    -- The send as it arrived, at the rates it went at; an item that never arrived drops off.
    SELECT jsonb_agg(jsonb_build_object('item_id', l.item_id, 'qty', l.received_qty, 'price_paise',
             (SELECT e.price_paise FROM public.kitchen_entry_lines e WHERE e.entry_id = v_entry.id AND e.item_id = l.item_id LIMIT 1)))
      INTO v_lines
      FROM public.kitchen_delivery_check_lines l WHERE l.check_id = v_check.id AND l.received_qty > 0;
    IF v_lines IS NULL THEN
      PERFORM public.kitchen_void_entry(v_entry.id, 'Delivery check: nothing arrived');
    ELSE
      SELECT * INTO v_new FROM public.kitchen_edit_entry(v_entry.id, jsonb_build_object(
        'type', 'sent', 'branch_id', v_entry.branch_id, 'party_id', v_entry.party_id, 'entry_date', v_entry.entry_date,
        'lines', v_lines, 'note', v_entry.note, 'lock_reason', 'Delivery check'));
    END IF;
  END IF;

  UPDATE public.kitchen_delivery_checks
     SET status = CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END, corrected_entry_id = v_new.id,
         decided_by = public.kitchen_actor_name(), decided_at = now()
   WHERE id = v_check.id AND tenant_id = p_tenant_id AND branch_id = p_branch_id;
  RETURN jsonb_build_object('status', CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END);
END $$;

-- ── Who may call what ────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.kitchen_send_request_id(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kitchen_send_latest(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kitchen_send_outlet(public.kitchen_entries) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kitchen_delivery_json(public.kitchen_entries, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kitchen_supply_json(public.kitchen_supply_requests) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kitchen_send_request_id(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_send_latest(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_send_outlet(public.kitchen_entries) TO service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_delivery_json(public.kitchen_entries, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_json(public.kitchen_supply_requests) TO service_role;

REVOKE ALL ON FUNCTION public.kitchen_supply_send(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_delivery_mine(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_delivery_check(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_delivery_pending(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_delivery_decide(uuid, uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_send(uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_delivery_mine(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_delivery_check(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_delivery_pending(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_delivery_decide(uuid, uuid, uuid, boolean) TO authenticated, service_role;
