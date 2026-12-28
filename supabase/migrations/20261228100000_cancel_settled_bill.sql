-- Task 377: an owner can cancel a bill that has already been settled.
--
-- The bill is not deleted. It keeps its items, its totals and the payment that was taken, and is marked
-- cancelled with who, when and why (bills.cancelled_at / cancelled_by / cancellation_reason, the same
-- columns an unpaid cancel uses), and one row is written to pos_audit_logs. Sales, Analytics and the
-- finance figures already leave out status = 'cancelled', so the sale drops out of every total.
-- Stock that the sale used is not put back, and a kitchen ticket already sent is not voided.
-- Only a signed-in owner of the tenant may call it; the reason is required.

CREATE OR REPLACE FUNCTION public.cancel_settled_bill(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_bill_id uuid,
  p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_staff_id   uuid;
  v_staff_name text;
  v_bill       record;
  v_reason     text := btrim(coalesce(p_reason, ''));
  v_paid_by    text;
BEGIN
  SELECT s.id, s.name INTO v_staff_id, v_staff_name
    FROM public.staff s
   WHERE s.auth_user_id = auth.uid() AND s.tenant_id = p_tenant_id AND s.role = 'owner'
   LIMIT 1;
  IF v_staff_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'NOT_OWNER', 'errorMessage', 'Only the owner can cancel a settled bill.');
  END IF;

  IF char_length(v_reason) < 3 THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'MISSING_REASON', 'errorMessage', 'A reason is required.');
  END IF;

  SELECT b.id, b.status, b.invoice_number, b.open_order_id, b.grand_total_paise, b.settled_at
    INTO v_bill
    FROM public.bills b
   WHERE b.id = p_bill_id AND b.tenant_id = p_tenant_id AND b.branch_id = p_branch_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'BILL_NOT_FOUND', 'errorMessage', 'Bill not found.');
  END IF;
  IF v_bill.status = 'cancelled' THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'ALREADY_CANCELLED', 'errorMessage', 'This bill is already cancelled.');
  END IF;
  IF v_bill.status <> 'paid' THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'NOT_SETTLED', 'errorMessage', 'Only a settled bill can be cancelled here.');
  END IF;

  SELECT string_agg(s.payment_type || ' ' || s.amount, ', ') INTO v_paid_by
    FROM public.settlements s WHERE s.bill_id = v_bill.id;

  UPDATE public.bills
     SET status = 'cancelled',
         document_status = 'cancelled'::pos_document_status,
         cancelled_at = now(),
         cancelled_by = v_staff_name,
         cancellation_reason = v_reason,
         updated_at = now()
   WHERE id = v_bill.id;

  IF v_bill.open_order_id IS NOT NULL THEN
    UPDATE public.open_orders
       SET status = 'cancelled', cancelled_at = now(), cancelled_by = v_staff_name, cancellation_reason = v_reason, updated_at = now()
     WHERE id = v_bill.open_order_id AND tenant_id = p_tenant_id AND branch_id = p_branch_id;
  END IF;

  INSERT INTO public.pos_audit_logs (tenant_id, branch_id, user_id, action_type, reference_type, reference_id, reason_code, notes, old_state, new_state)
  VALUES (p_tenant_id, p_branch_id, v_staff_id, 'CANCEL_SETTLED_BILL', 'bill', v_bill.id, 'OWNER_CANCEL', v_reason,
          jsonb_build_object('invoice_number', v_bill.invoice_number, 'status', 'paid', 'grand_total_paise', v_bill.grand_total_paise,
                             'settled_at', v_bill.settled_at, 'paid_by', v_paid_by),
          jsonb_build_object('status', 'cancelled'));

  RETURN jsonb_build_object('success', true, 'errorCode', NULL, 'errorMessage', NULL,
                            'data', jsonb_build_object('billId', v_bill.id, 'invoiceNumber', v_bill.invoice_number));
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_settled_bill(uuid, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_settled_bill(uuid, uuid, uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.cancel_settled_bill(uuid, uuid, uuid, text) TO authenticated, service_role;
