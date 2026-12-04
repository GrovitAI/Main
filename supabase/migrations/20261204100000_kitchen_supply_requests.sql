-- Task 346: supply requests. A branch asks the Central Kitchen for items; the kitchen sees what is
-- waiting and marks each request sent or declined. A request moves no stock and no money: the send
-- is still recorded on the kitchen's Send screen.
--
--   * kitchen_supply_requests / _lines: branch_id is the kitchen, as on every kitchen table;
--     outlet_id is the branch asking.
--   * Neither table is open to the app. A branch reads item names and units only (never a price,
--     a cost or the kitchen's stock) and only its own requests.
-- Idempotent: safe to run twice.

CREATE TABLE IF NOT EXISTS public.kitchen_supply_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  branch_id       uuid NOT NULL REFERENCES public.branches(id),
  outlet_id       uuid NOT NULL REFERENCES public.branches(id),
  status          text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'declined', 'cancelled')),
  note            text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 200),
  request_key     text NOT NULL CHECK (length(request_key) BETWEEN 12 AND 80),
  requested_by_id uuid,
  requested_by    text NOT NULL,
  closed_by       text,
  closed_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kitchen_supply_request_once UNIQUE (tenant_id, outlet_id, request_key),
  CONSTRAINT kitchen_supply_not_itself CHECK (outlet_id <> branch_id)
);
CREATE INDEX IF NOT EXISTS kitchen_supply_kitchen_idx ON public.kitchen_supply_requests (tenant_id, branch_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS kitchen_supply_outlet_idx ON public.kitchen_supply_requests (tenant_id, outlet_id, created_at DESC);
ALTER TABLE public.kitchen_supply_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kitchen_supply_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kitchen_supply_requests TO service_role;

CREATE TABLE IF NOT EXISTS public.kitchen_supply_lines (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  branch_id  uuid NOT NULL,
  request_id uuid NOT NULL REFERENCES public.kitchen_supply_requests(id) ON DELETE CASCADE,
  item_id    uuid NOT NULL REFERENCES public.kitchen_items(id),
  qty        numeric(14,3) NOT NULL CHECK (qty > 0 AND qty <= 100000),
  CONSTRAINT kitchen_supply_item_once UNIQUE (request_id, item_id)
);
ALTER TABLE public.kitchen_supply_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kitchen_supply_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kitchen_supply_lines TO service_role;

-- ── Helpers (not callable by the app) ────────────────────────────────────────

-- The tenant's Central Kitchen; a warehouse only when there is no kitchen.
CREATE OR REPLACE FUNCTION public.kitchen_supply_kitchen(p_tenant_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT b.id FROM public.branches b
   WHERE b.tenant_id = p_tenant_id AND b.is_active AND b.branch_type IN ('CENTRAL_KITCHEN', 'WAREHOUSE')
   ORDER BY (b.branch_type = 'CENTRAL_KITCHEN') DESC, b.id LIMIT 1;
$$;

-- May this login ask for supplies for this branch? A branch of its own, never the kitchen itself.
CREATE OR REPLACE FUNCTION public.kitchen_supply_outlet_ok(p_tenant_id uuid, p_outlet_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(auth.uid() IS NOT NULL
    AND public.auth_can_access_branch(p_tenant_id, p_outlet_id)
    AND public.auth_role() IN ('owner', 'admin', 'manager', 'cashier', 'kitchen')
    AND EXISTS (SELECT 1 FROM public.branches b WHERE b.id = p_outlet_id AND b.tenant_id = p_tenant_id
      AND b.is_active AND coalesce(b.branch_type, '') NOT IN ('CENTRAL_KITCHEN', 'WAREHOUSE')), false);
$$;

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
     WHERE l.request_id = p_request.id), '[]'::jsonb));
$$;

-- ── The branch's side ────────────────────────────────────────────────────────

-- What can be asked for: names and units only.
CREATE OR REPLACE FUNCTION public.kitchen_supply_catalog(p_tenant_id uuid, p_branch_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_kitchen uuid;
BEGIN
  IF NOT public.kitchen_supply_outlet_ok(p_tenant_id, p_branch_id) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  v_kitchen := public.kitchen_supply_kitchen(p_tenant_id);
  IF v_kitchen IS NULL THEN RAISE EXCEPTION 'SUPPLY_NO_KITCHEN' USING ERRCODE = 'P0001'; END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'unit', i.unit) ORDER BY i.name)
    FROM public.kitchen_items i WHERE i.tenant_id = p_tenant_id AND i.branch_id = v_kitchen AND i.is_active), '[]'::jsonb);
END $$;

-- This branch's latest requests, newest first.
CREATE OR REPLACE FUNCTION public.kitchen_supply_mine(p_tenant_id uuid, p_branch_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.kitchen_supply_outlet_ok(p_tenant_id, p_branch_id) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(public.kitchen_supply_json(r) ORDER BY r.created_at DESC)
    FROM (SELECT * FROM public.kitchen_supply_requests q WHERE q.tenant_id = p_tenant_id AND q.outlet_id = p_branch_id
           ORDER BY q.created_at DESC LIMIT 30) r), '[]'::jsonb);
END $$;

-- The same request sent twice (a retry after a dropped connection) is saved once.
-- A new request, or a change to one still waiting. p: tenant_id, branch_id (the branch asking),
-- id (when changing), request_key, note, lines [{item_id, qty}].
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
  UPDATE public.kitchen_supply_requests SET status = 'cancelled', closed_by = public.kitchen_actor_name(), closed_at = now(), updated_at = now()
   WHERE id = v_request.id RETURNING * INTO v_request;
  RETURN public.kitchen_supply_json(v_request);
END $$;

-- ── The kitchen's side ───────────────────────────────────────────────────────

-- Everything waiting, oldest first, then the last 30 closed.
CREATE OR REPLACE FUNCTION public.kitchen_supply_list(p_tenant_id uuid, p_branch_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.kitchen_can_use(p_tenant_id, p_branch_id) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'waiting', coalesce((SELECT jsonb_agg(public.kitchen_supply_json(r) ORDER BY r.created_at)
      FROM public.kitchen_supply_requests r WHERE r.tenant_id = p_tenant_id AND r.branch_id = p_branch_id AND r.status = 'waiting'), '[]'::jsonb),
    'closed', coalesce((SELECT jsonb_agg(public.kitchen_supply_json(r) ORDER BY r.created_at DESC)
      FROM (SELECT * FROM public.kitchen_supply_requests q WHERE q.tenant_id = p_tenant_id AND q.branch_id = p_branch_id
             AND q.status <> 'waiting' ORDER BY q.created_at DESC LIMIT 30) r), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.kitchen_supply_close(p_tenant_id uuid, p_branch_id uuid, p_request_id uuid, p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_request public.kitchen_supply_requests%ROWTYPE;
BEGIN
  IF NOT (public.kitchen_can_use(p_tenant_id, p_branch_id) AND public.kitchen_can(p_tenant_id, p_branch_id, 'entries.send')) THEN
    RAISE EXCEPTION 'SUPPLY_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('sent', 'declined') THEN
    RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.kitchen_supply_requests
   WHERE id = p_request_id AND tenant_id = p_tenant_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLY_INVALID' USING ERRCODE = '22023'; END IF;
  IF v_request.status <> 'waiting' THEN RAISE EXCEPTION 'SUPPLY_CLOSED' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.kitchen_supply_requests SET status = p_status, closed_by = public.kitchen_actor_name(), closed_at = now(), updated_at = now()
   WHERE id = v_request.id RETURNING * INTO v_request;
  RETURN public.kitchen_supply_json(v_request);
END $$;

-- ── Who may call what ────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.kitchen_supply_kitchen(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kitchen_supply_outlet_ok(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kitchen_supply_json(public.kitchen_supply_requests) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_kitchen(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_outlet_ok(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_json(public.kitchen_supply_requests) TO service_role;

REVOKE ALL ON FUNCTION public.kitchen_supply_catalog(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_supply_mine(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_supply_save(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_supply_cancel(uuid, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_supply_list(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_supply_close(uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_catalog(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_mine(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_save(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_cancel(uuid, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_list(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_close(uuid, uuid, uuid, text) TO authenticated, service_role;
