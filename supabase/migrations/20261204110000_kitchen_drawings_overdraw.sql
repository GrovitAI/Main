-- Task 348: an owner can take more into drawings than Cash or Bank shows. A mistake in another entry
-- can leave the figure short of the money really there, so the app offers an Overdraw switch and the
-- balance then reads below zero until the mistake is put right.
--   * kitchen_drawings_record takes p->>'overdraw'; only 'true' skips the account check, and only
--     for money in. Spending and putting back are still limited to what is left in the drawings.
--   * The audit entry says when an account was overdrawn.
-- As in 20261123100000_kitchen_drawings_opening.sql otherwise. Idempotent: safe to run twice.

CREATE OR REPLACE FUNCTION public.kitchen_drawings_record(p jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tenant uuid := nullif(p->>'tenant_id', '')::uuid;
  v_branch uuid := nullif(p->>'branch_id', '')::uuid;
  v_owner uuid := nullif(p->>'owner_id', '')::uuid;
  v_kind text := p->>'kind';
  v_account text := nullif(p->>'account', '');
  v_amount bigint := nullif(p->>'amount_paise', '')::bigint;
  v_category text := nullif(btrim(coalesce(p->>'category', '')), '');
  v_note text := nullif(btrim(coalesce(p->>'note', '')), '');
  v_date date := coalesce(nullif(p->>'draw_date', '')::date, (now() AT TIME ZONE 'Asia/Kolkata')::date);
  v_key text := p->>'request_key';
  v_overdraw boolean := coalesce(p->>'overdraw', '') = 'true';
  v_overdrawn boolean := false;
  v_existing uuid;
  v_id uuid;
  v_by text;
  v_left bigint;
  v_summary jsonb;
BEGIN
  IF auth.uid() IS NULL OR v_tenant IS NULL OR v_branch IS NULL OR NOT public.kitchen_is_owner(v_tenant, v_branch) THEN
    RAISE EXCEPTION 'KITCHEN_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('in', 'spend', 'back', 'opening') OR v_amount IS NULL OR v_amount NOT BETWEEN 1 AND 100000000000
     OR v_date > (now() AT TIME ZONE 'Asia/Kolkata')::date OR coalesce(length(v_key), 0) NOT BETWEEN 12 AND 80
     OR coalesce(length(v_note), 0) > 200 OR coalesce(length(v_category), 0) > 40
     OR (v_kind IN ('in', 'back') AND (v_account IS NULL OR v_account NOT IN ('cash', 'bank')))
     OR (v_kind = 'spend' AND v_category IS NULL) THEN
    RAISE EXCEPTION 'KITCHEN_DRAWINGS_INVALID' USING ERRCODE = '22023';
  END IF;
  IF v_kind = 'spend' THEN v_account := NULL;
  ELSIF v_kind = 'opening' THEN v_account := NULL; v_category := NULL;
  ELSE v_category := NULL; END IF;
  -- The account belongs to one of this tenant's owners.
  IF NOT EXISTS (SELECT 1 FROM public.staff s WHERE s.id = v_owner AND s.tenant_id = v_tenant AND s.role = 'owner' AND s.status = 'active' AND s.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'KITCHEN_DRAWINGS_OWNER' USING ERRCODE = 'P0002';
  END IF;
  -- Spending, and money put back, come only from the owner's own drawings.
  IF v_kind IN ('spend', 'back') AND v_owner IS DISTINCT FROM public.kitchen_staff_id() THEN
    RAISE EXCEPTION 'KITCHEN_DRAWINGS_NOT_YOURS' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_existing FROM public.kitchen_drawings WHERE tenant_id = v_tenant AND branch_id = v_branch AND request_key = v_key;
  IF FOUND THEN RETURN v_existing; END IF;
  -- One at a time per owner, so two spends cannot both pass the balance check.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_tenant::text || v_branch::text || v_owner::text, 282));
  IF v_kind IN ('spend', 'back') THEN
    v_left := public.kitchen_drawings_balance(v_tenant, v_branch, v_owner);
    IF v_amount > v_left THEN RAISE EXCEPTION 'KITCHEN_DRAWINGS_SHORT' USING ERRCODE = '22023'; END IF;
  ELSIF v_kind = 'in' THEN
    v_summary := public.kitchen_money_summary(v_tenant, v_branch);
    v_overdrawn := v_amount > coalesce((v_summary->>(v_account || '_paise'))::bigint, 0);
    IF v_overdrawn AND NOT v_overdraw THEN
      RAISE EXCEPTION 'KITCHEN_DRAWINGS_SOURCE_SHORT' USING ERRCODE = '22023';
    END IF;
  END IF;
  v_by := coalesce((SELECT s.name FROM public.staff s WHERE s.auth_user_id = auth.uid() AND s.status = 'active'
    AND s.deleted_at IS NULL ORDER BY s.created_at LIMIT 1), 'Owner');
  INSERT INTO public.kitchen_drawings (tenant_id, branch_id, owner_id, kind, account, amount_paise, category, note, draw_date, request_key, created_by, created_by_id)
  VALUES (v_tenant, v_branch, v_owner, v_kind, v_account, v_amount, v_category, v_note, v_date, v_key, v_by, auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.kitchen_audit(v_tenant, v_branch, 'drawing_' || v_kind, 'drawing', v_id, v_date, NULL,
    jsonb_build_object('owner_id', v_owner, 'amount_paise', v_amount, 'account', v_account)
    || CASE WHEN v_overdrawn THEN jsonb_build_object('overdrawn', true) ELSE '{}'::jsonb END);
  RETURN v_id;
END $$;

REVOKE ALL ON FUNCTION public.kitchen_drawings_record(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kitchen_drawings_record(jsonb) TO authenticated, service_role;
