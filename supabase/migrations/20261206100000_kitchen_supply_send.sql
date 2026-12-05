-- Task 350: a waiting supply request is answered by sending it. The kitchen opens the request, the
-- Send slip fills with what was asked, and saving records the delivery and marks the request sent
-- together, in one transaction: neither can happen without the other, and the same request cannot
-- be sent twice from two phones.
--
-- kitchen_supply_close stays as it was (the app still uses it to decline).
-- Idempotent: safe to run twice.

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
     SET status = 'sent', closed_by = public.kitchen_actor_name(), closed_at = now(), updated_at = now()
   WHERE id = v_request.id AND tenant_id = v_tenant AND branch_id = v_branch;
  RETURN v_entry;
END $$;

REVOKE ALL ON FUNCTION public.kitchen_supply_send(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_send(uuid, jsonb) TO authenticated, service_role;
