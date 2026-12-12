-- Task 365: one menu for every branch, and cashiers can change it as managers can.
--
--   * The till already billed from the whole menu; the Menu screen and the table QR menu now show
--     it too. An item's branch_id only records where it was added.
--   * auth_can_edit_menu is owner, admin, manager and cashier. auth_is_manager is left alone, so
--     nothing else opens up.
--   * Any of them, at any branch, may add an item, change one and add a category. A change applies
--     to every branch.
--   * Deleting rows outright, and changing a category, stay as they were; the app does neither
--     from the Menu.
-- Idempotent.

CREATE OR REPLACE FUNCTION public.auth_can_edit_menu()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT coalesce((SELECT role FROM public.auth_staff_row()) IN ('owner', 'admin', 'manager', 'cashier'), false); $$;

REVOKE ALL ON FUNCTION public.auth_can_edit_menu() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auth_can_edit_menu() TO authenticated, service_role;

DROP POLICY IF EXISTS products_insert ON public.products;
CREATE POLICY products_insert ON public.products FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.auth_tenant_id() AND public.auth_can_edit_menu());

DROP POLICY IF EXISTS products_update ON public.products;
CREATE POLICY products_update ON public.products FOR UPDATE TO authenticated
  USING (tenant_id = public.auth_tenant_id() AND public.auth_can_edit_menu())
  WITH CHECK (tenant_id = public.auth_tenant_id() AND public.auth_can_edit_menu());

DROP POLICY IF EXISTS categories_insert ON public.categories;
CREATE POLICY categories_insert ON public.categories FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.auth_tenant_id() AND public.auth_can_edit_menu());

-- The table QR menu and its orders, as in 20261123110000 but from the whole menu.
CREATE OR REPLACE FUNCTION public.qr_public_menu(p_code text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_t public.qr_tables%ROWTYPE; v_branch text;
BEGIN
  IF p_code IS NULL OR p_code !~ '^[0-9a-f]{20}$' THEN RETURN NULL; END IF;
  SELECT * INTO v_t FROM public.qr_tables WHERE code = p_code AND is_active;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.qr_ordering_settings s WHERE s.tenant_id = v_t.tenant_id AND s.branch_id = v_t.branch_id AND s.enabled) THEN RETURN NULL; END IF;
  SELECT b.name INTO v_branch FROM public.branches b WHERE b.id = v_t.branch_id AND b.is_active;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'branch', v_branch,
    'table', v_t.label,
    'categories', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name)
      FROM public.categories c WHERE c.tenant_id = v_t.tenant_id
        AND EXISTS (SELECT 1 FROM public.products p WHERE p.category_id = c.id AND p.tenant_id = v_t.tenant_id
          AND p.is_active AND p.is_available IS NOT FALSE)), '[]'::jsonb),
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'price', p.price, 'category_id', p.category_id) ORDER BY p.name)
      FROM public.products p WHERE p.tenant_id = v_t.tenant_id AND p.is_active AND p.is_available IS NOT FALSE), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.qr_place_order(p_code text, p_items jsonb, p_customer_name text, p_note text, p_request_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_t public.qr_tables%ROWTYPE; v_name text := nullif(btrim(coalesce(p_customer_name, '')), ''); v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_existing public.qr_orders%ROWTYPE; v_lines jsonb; v_asked integer; v_found integer; v_total numeric(12, 2); v_id uuid;
BEGIN
  IF p_code IS NULL OR p_code !~ '^[0-9a-f]{20}$' THEN RAISE EXCEPTION 'QR_CLOSED' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_t FROM public.qr_tables WHERE code = p_code AND is_active;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.qr_ordering_settings s WHERE s.tenant_id = v_t.tenant_id AND s.branch_id = v_t.branch_id AND s.enabled) THEN
    RAISE EXCEPTION 'QR_CLOSED' USING ERRCODE = 'P0002';
  END IF;
  IF coalesce(length(p_request_key), 0) NOT BETWEEN 12 AND 80 OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 30 OR coalesce(length(v_name), 0) > 60 OR coalesce(length(v_note), 0) > 200 THEN
    RAISE EXCEPTION 'QR_INVALID' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_existing FROM public.qr_orders WHERE table_id = v_t.id AND request_key = p_request_key;
  IF FOUND THEN
    RETURN jsonb_build_object('id', v_existing.id, 'status', v_existing.status, 'total', v_existing.total, 'table', v_existing.table_label);
  END IF;
  -- One at a time per table, so the limits below cannot be passed by two orders at once.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_t.id::text, 330));
  IF (SELECT count(*) FROM public.qr_orders o WHERE o.table_id = v_t.id AND o.status = 'pending' AND o.created_at > now() - public.qr_order_window()) >= 3
     OR (SELECT count(*) FROM public.qr_orders o WHERE o.table_id = v_t.id AND o.created_at > now() - interval '10 minutes') >= 6 THEN
    RAISE EXCEPTION 'QR_BUSY' USING ERRCODE = '53400';
  END IF;
  BEGIN
    -- Every line must be a product and a quantity of 1 to 20; nothing is dropped quietly.
    IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_items) AS x(product_id uuid, qty integer) WHERE x.product_id IS NULL OR x.qty IS NULL OR x.qty NOT BETWEEN 1 AND 20) THEN
      RAISE EXCEPTION 'QR_INVALID' USING ERRCODE = '22023';
    END IF;
    WITH asked AS (
      SELECT x.product_id, least(sum(x.qty), 20)::integer AS qty
        FROM jsonb_to_recordset(p_items) AS x(product_id uuid, qty integer)
       WHERE x.product_id IS NOT NULL AND x.qty BETWEEN 1 AND 20
       GROUP BY x.product_id)
    SELECT count(*), count(p.id), coalesce(sum(p.price * a.qty), 0),
           jsonb_agg(jsonb_build_object('product_id', p.id, 'name', p.name, 'price', p.price, 'qty', a.qty) ORDER BY p.name) FILTER (WHERE p.id IS NOT NULL)
      INTO v_asked, v_found, v_total, v_lines
      FROM asked a
      LEFT JOIN public.products p ON p.id = a.product_id AND p.tenant_id = v_t.tenant_id AND p.is_active AND p.is_available IS NOT FALSE;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN
    RAISE EXCEPTION 'QR_INVALID' USING ERRCODE = '22023';
  END;
  IF v_asked IS NULL OR v_asked = 0 THEN RAISE EXCEPTION 'QR_INVALID' USING ERRCODE = '22023'; END IF;
  IF v_found <> v_asked THEN RAISE EXCEPTION 'QR_ITEM_GONE' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO public.qr_orders (tenant_id, branch_id, table_id, table_label, customer_name, note, items, total, request_key)
  VALUES (v_t.tenant_id, v_t.branch_id, v_t.id, v_t.label, v_name, v_note, v_lines, v_total, p_request_key)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'status', 'pending', 'total', v_total, 'table', v_t.label);
END $$;

REVOKE ALL ON FUNCTION public.qr_public_menu(text), public.qr_place_order(text, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qr_public_menu(text), public.qr_place_order(text, jsonb, text, text, text) TO service_role;
