-- Task 384: every bill reprint is recorded - who, when, which bill, and whether it printed.
--
-- One row per reprint in pos_audit_logs (action REPRINT_BILL). The bill's reference is the bill for a
-- settled bill reprinted from Orders, and the order for the bill reprinted from the billing screen
-- before it is settled. Only a signed-in member of the tenant who may use the branch can write one.
-- It is a record, never a gate: it returns nothing and a reprint does not wait on it.

CREATE OR REPLACE FUNCTION public.log_bill_reprint(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_reference_type text,
  p_reference_id uuid,
  p_label text,
  p_printed boolean,
  p_error text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_staff_id   uuid;
  v_staff_name text;
BEGIN
  IF p_reference_type NOT IN ('bill', 'order') OR p_reference_id IS NULL THEN RETURN; END IF;
  SELECT s.id, s.name INTO v_staff_id, v_staff_name
    FROM public.staff s
   WHERE s.auth_user_id = auth.uid() AND s.tenant_id = p_tenant_id AND s.status = 'active' AND s.deleted_at IS NULL
   ORDER BY s.created_at LIMIT 1;
  IF v_staff_id IS NULL OR NOT public.auth_can_access_branch(p_tenant_id, p_branch_id) THEN RETURN; END IF;

  INSERT INTO public.pos_audit_logs (tenant_id, branch_id, user_id, action_type, reference_type, reference_id, reason_code, notes, new_state)
  VALUES (p_tenant_id, p_branch_id, v_staff_id, 'REPRINT_BILL', p_reference_type, p_reference_id, 'REPRINT',
          left(btrim(coalesce(p_label, '')), 120),
          jsonb_build_object('by', v_staff_name, 'printed', p_printed, 'error', left(nullif(btrim(coalesce(p_error, '')), ''), 200)));
END;
$$;

REVOKE ALL ON FUNCTION public.log_bill_reprint(uuid, uuid, text, uuid, text, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.log_bill_reprint(uuid, uuid, text, uuid, text, boolean, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.log_bill_reprint(uuid, uuid, text, uuid, text, boolean, text) TO authenticated, service_role;
