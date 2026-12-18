-- ============================================================================
-- Task 372: every supply request has a number (#1, #2, ...) so the branch and the
-- kitchen can name it to each other and find it again. Numbers run in the order
-- the requests were made; the ones already there are numbered by when they were
-- asked. A number is never reused, and a cancelled request keeps its own.
--
-- The one change to a function is kitchen_supply_json (as in
-- 20261209100000_kitchen_supply_accept.sql), which now also gives 'request_no'.
--
-- Idempotent: IF NOT EXISTS, numbers only where there is none, CREATE OR REPLACE.
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS public.kitchen_supply_request_no_seq;
ALTER TABLE public.kitchen_supply_requests ADD COLUMN IF NOT EXISTS request_no bigint;

UPDATE public.kitchen_supply_requests r
   SET request_no = n.rn
  FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) + coalesce((SELECT max(request_no) FROM public.kitchen_supply_requests), 0) AS rn
          FROM public.kitchen_supply_requests WHERE request_no IS NULL) n
 WHERE r.id = n.id;

SELECT setval('public.kitchen_supply_request_no_seq',
              greatest(coalesce((SELECT max(request_no) FROM public.kitchen_supply_requests), 0), 1),
              coalesce((SELECT max(request_no) FROM public.kitchen_supply_requests), 0) > 0);

ALTER TABLE public.kitchen_supply_requests ALTER COLUMN request_no SET DEFAULT nextval('public.kitchen_supply_request_no_seq');
ALTER TABLE public.kitchen_supply_requests ALTER COLUMN request_no SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS kitchen_supply_request_no_idx ON public.kitchen_supply_requests (request_no);
ALTER SEQUENCE public.kitchen_supply_request_no_seq OWNED BY public.kitchen_supply_requests.request_no;

CREATE OR REPLACE FUNCTION public.kitchen_supply_json(p_request public.kitchen_supply_requests)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'id', p_request.id,
    'request_no', p_request.request_no,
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

REVOKE ALL ON FUNCTION public.kitchen_supply_json(public.kitchen_supply_requests) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_json(public.kitchen_supply_requests) TO service_role;
