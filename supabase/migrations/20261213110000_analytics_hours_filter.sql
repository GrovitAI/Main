-- Task 367: the Analytics "business hours" filter. Until now the app asked for two times and
-- filtered nothing. Each report function takes an optional time of day (India time): a sale
-- counts when it was paid (or, unpaid, when it was billed) from p_from_time up to p_to_time,
-- and a range such as 18:00 to 02:00 runs past midnight. Without them nothing changes, so
-- apps not yet updated keep working. The old signatures are dropped so a call is not ambiguous.
-- Run after 20261213100000_branch_business_hours.sql.

CREATE OR REPLACE FUNCTION public.in_time_window(p_at timestamptz, p_from time, p_to time, p_timezone text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $$
  SELECT CASE WHEN p_from IS NULL OR p_to IS NULL OR p_from = p_to THEN true
              WHEN p_from < p_to THEN t.at >= p_from AND t.at < p_to
              ELSE t.at >= p_from OR t.at < p_to END
  FROM (SELECT (p_at AT TIME ZONE p_timezone)::time AS at) t
$$;
REVOKE ALL ON FUNCTION public.in_time_window(timestamptz, time, time, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.in_time_window(timestamptz, time, time, text) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_analytics_summary(uuid, uuid, timestamptz, timestamptz, text);
CREATE OR REPLACE FUNCTION public.get_analytics_summary(p_tenant_id uuid, p_branch_id uuid, p_start_ts timestamp with time zone, p_end_ts timestamp with time zone, p_timezone text DEFAULT 'Asia/Kolkata'::text, p_from_time time DEFAULT NULL, p_to_time time DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  result json;
BEGIN
  WITH filtered_bills AS (
    SELECT id, status, total_amount, subtotal, tax_amount, discount_amount, discount_type, discount_value
    FROM bills
    WHERE tenant_id = p_tenant_id
      AND (p_branch_id IS NULL OR branch_id = p_branch_id)
      AND (
        (status = 'paid' AND settled_at >= p_start_ts AND settled_at < p_end_ts)
        OR
        (status != 'paid' AND created_at >= p_start_ts AND created_at < p_end_ts)
      )
      AND public.in_time_window(CASE WHEN status = 'paid' THEN settled_at ELSE created_at END, p_from_time, p_to_time, p_timezone)
  ),
  categorised AS (
    SELECT
      id,
      status,
      total_amount,
      subtotal,
      tax_amount,
      discount_amount,
      -- Authoritative complimentary marker (set by settleOrderById)
      (status = 'paid' AND discount_type = 'percent' AND discount_value = 100) AS is_comp
    FROM filtered_bills
  ),
  bill_metrics AS (
    SELECT
      -- Total Sales = paid non-comp + unpaid (excludes comp + cancelled)
      COALESCE(SUM(CASE WHEN status IN ('paid','unpaid') AND NOT is_comp THEN total_amount ELSE 0 END), 0) AS total_sales,
      COUNT(CASE WHEN status IN ('paid','unpaid') AND NOT is_comp THEN 1 END) AS total_orders,
      COALESCE(SUM(CASE WHEN status IN ('paid','unpaid') AND NOT is_comp THEN tax_amount ELSE 0 END), 0) AS tax_collected,
      COUNT(CASE WHEN status = 'cancelled' THEN 1 END) AS cancelled_orders,
      COALESCE(SUM(CASE WHEN status = 'paid' AND NOT is_comp THEN total_amount ELSE 0 END), 0) AS collected_revenue,
      COALESCE(SUM(CASE WHEN status = 'unpaid' THEN total_amount ELSE 0 END), 0) AS pending_collections,
      COALESCE(SUM(CASE WHEN status IN ('paid','unpaid') AND NOT is_comp THEN discount_amount ELSE 0 END), 0) AS total_discounts,
      COALESCE(SUM(CASE WHEN status = 'cancelled' THEN subtotal ELSE 0 END), 0) AS cancelled_sales,
      -- Complimentary Value = gross food value given away
      COALESCE(SUM(CASE WHEN is_comp THEN subtotal ELSE 0 END), 0) AS complimentary_value,
      COUNT(CASE WHEN is_comp THEN 1 END) AS complimentary_count
    FROM categorised
  ),
  sales_bill_ids AS (
    SELECT id FROM categorised
    WHERE status IN ('paid','unpaid') AND NOT is_comp
  ),
  item_metrics AS (
    SELECT COALESCE(SUM(bi.qty), 0) AS items_sold
    FROM bill_items bi
    WHERE bi.bill_id IN (SELECT id FROM sales_bill_ids)
  )
  SELECT json_build_object(
    'totalSales',          ROUND(bm.total_sales::numeric, 2),
    'totalOrders',         bm.total_orders,
    'avgOrderValue',       CASE WHEN bm.total_orders > 0
                             THEN ROUND((bm.total_sales / bm.total_orders)::numeric, 2)
                             ELSE 0
                           END,
    'itemsSold',           im.items_sold,
    'taxCollected',        ROUND(bm.tax_collected::numeric, 2),
    'cancelledOrders',     bm.cancelled_orders,
    'collectedRevenue',    ROUND(bm.collected_revenue::numeric, 2),
    'pendingCollections',  ROUND(bm.pending_collections::numeric, 2),
    'totalDiscounts',      ROUND(bm.total_discounts::numeric, 2),
    'cancelledSales',      ROUND(bm.cancelled_sales::numeric, 2),
    'complimentaryValue',  ROUND(bm.complimentary_value::numeric, 2),
    'complimentaryCount',  bm.complimentary_count
  ) INTO result
  FROM bill_metrics bm, item_metrics im;

  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_analytics_summary(uuid, uuid, timestamptz, timestamptz, text, time, time) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_summary(uuid, uuid, timestamptz, timestamptz, text, time, time) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_analytics_sales_trend(uuid, uuid, timestamptz, timestamptz, text);
CREATE OR REPLACE FUNCTION public.get_analytics_sales_trend(p_tenant_id uuid, p_branch_id uuid, p_start_ts timestamp with time zone, p_end_ts timestamp with time zone, p_timezone text DEFAULT 'Asia/Kolkata'::text, p_from_time time DEFAULT NULL, p_to_time time DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  result json;
BEGIN
  WITH filtered_sales AS (
    SELECT
      total_amount,
      settled_at,
      created_at,
      status,
      discount_type,
      discount_value,
      branch_id
    FROM bills
    WHERE tenant_id = p_tenant_id
      AND (p_branch_id IS NULL OR branch_id = p_branch_id)
      AND (
        (status = 'paid' AND settled_at >= p_start_ts AND settled_at < p_end_ts)
        OR
        (status != 'paid' AND created_at >= p_start_ts AND created_at < p_end_ts)
      )
      -- Exclude complimentary and cancelled from sales trends
      AND NOT (status = 'cancelled')
      AND NOT (discount_type = 'percent' AND discount_value = 100)
      AND status IN ('paid', 'unpaid')
      AND public.in_time_window(CASE WHEN status = 'paid' THEN settled_at ELSE created_at END, p_from_time, p_to_time, p_timezone)
  ),
  with_local AS (
    SELECT
      f.total_amount,
      -- Effective reporting timestamp converted to local
      CASE WHEN f.status = 'paid' THEN f.settled_at ELSE f.created_at END AT TIME ZONE p_timezone AS local_ts,
      public.business_day_start(br.opens_at, br.closes_at) AS day_start
    FROM filtered_sales f
    LEFT JOIN branches br ON br.id = f.branch_id
  ),
  -- Business date: each branch's own day
  with_biz_date AS (
    SELECT
      total_amount,
      local_ts,
      DATE(local_ts - day_start) AS biz_date,
      EXTRACT(HOUR FROM local_ts)::int AS local_hour
    FROM with_local
  ),
  daily_agg AS (
    SELECT
      biz_date,
      TO_CHAR(biz_date, 'DD Mon') AS label,
      ROUND(COALESCE(SUM(total_amount), 0)::numeric, 2) AS sales,
      COUNT(*) AS orders
    FROM with_biz_date
    GROUP BY biz_date
    ORDER BY biz_date
  ),
  hourly_agg AS (
    SELECT
      local_hour AS hour_num,
      LPAD(local_hour::text, 2, '0') || ':00' AS hour_label,
      ROUND(COALESCE(SUM(total_amount), 0)::numeric, 2) AS sales
    FROM with_biz_date
    GROUP BY local_hour
    ORDER BY local_hour
  )
  SELECT json_build_object(
    'salesByDay',  COALESCE((SELECT json_agg(json_build_object(
                      'label', d.label,
                      'sales', d.sales,
                      'orders', d.orders
                    ) ORDER BY d.biz_date) FROM daily_agg d), '[]'::json),
    'salesByHour', COALESCE((SELECT json_agg(json_build_object(
                      'hour', h.hour_label,
                      'sales', h.sales
                    ) ORDER BY h.hour_num) FROM hourly_agg h), '[]'::json)
  ) INTO result;

  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_analytics_sales_trend(uuid, uuid, timestamptz, timestamptz, text, time, time) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_sales_trend(uuid, uuid, timestamptz, timestamptz, text, time, time) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_analytics_payment_split(uuid, uuid, timestamptz, timestamptz);
CREATE OR REPLACE FUNCTION public.get_analytics_payment_split(p_tenant_id uuid, p_branch_id uuid, p_start_ts timestamp with time zone, p_end_ts timestamp with time zone, p_from_time time DEFAULT NULL, p_to_time time DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  result json;
BEGIN
  WITH sales_bills AS (
    SELECT id
    FROM bills
    WHERE tenant_id = p_tenant_id
      AND (p_branch_id IS NULL OR branch_id = p_branch_id)
      AND (
        (status = 'paid' AND settled_at >= p_start_ts AND settled_at < p_end_ts)
        OR
        (status = 'unpaid' AND created_at >= p_start_ts AND created_at < p_end_ts)
      )
      -- Exclude complimentary
      AND NOT (discount_type = 'percent' AND discount_value = 100)
      AND public.in_time_window(CASE WHEN status = 'paid' THEN settled_at ELSE created_at END, p_from_time, p_to_time, 'Asia/Kolkata')
  ),
  payment_agg AS (
    SELECT
      UPPER(s.payment_type) AS payment_type,
      ROUND(COALESCE(SUM(s.amount), 0)::numeric, 2) AS total
    FROM settlements s
    WHERE s.bill_id IN (SELECT id FROM sales_bills)
      AND s.tenant_id = p_tenant_id
      AND (p_branch_id IS NULL OR s.branch_id = p_branch_id)
    GROUP BY UPPER(s.payment_type)
    HAVING SUM(s.amount) > 0
    ORDER BY total DESC
  )
  SELECT COALESCE(
    (SELECT json_agg(json_build_object(
      'payment_type', pa.payment_type,
      'total', pa.total
    )) FROM payment_agg pa),
    '[]'::json
  ) INTO result;

  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_analytics_payment_split(uuid, uuid, timestamptz, timestamptz, time, time) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_payment_split(uuid, uuid, timestamptz, timestamptz, time, time) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_analytics_item_performance(uuid, uuid, timestamptz, timestamptz);
CREATE OR REPLACE FUNCTION public.get_analytics_item_performance(p_tenant_id uuid, p_branch_id uuid, p_start_ts timestamp with time zone, p_end_ts timestamp with time zone, p_from_time time DEFAULT NULL, p_to_time time DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  result json;
BEGIN
  WITH sales_bills AS (
    SELECT id
    FROM bills
    WHERE tenant_id = p_tenant_id
      AND (p_branch_id IS NULL OR branch_id = p_branch_id)
      AND (
        (status = 'paid' AND settled_at >= p_start_ts AND settled_at < p_end_ts)
        OR
        (status = 'unpaid' AND created_at >= p_start_ts AND created_at < p_end_ts)
      )
      -- Exclude complimentary
      AND NOT (discount_type = 'percent' AND discount_value = 100)
      AND status IN ('paid', 'unpaid')
      AND public.in_time_window(CASE WHEN status = 'paid' THEN settled_at ELSE created_at END, p_from_time, p_to_time, 'Asia/Kolkata')
  ),
  item_agg AS (
    SELECT
      bi.item_name,
      COALESCE(SUM(bi.qty), 0)::int AS qty,
      ROUND(COALESCE(SUM(bi.price * bi.qty), 0)::numeric, 2) AS revenue
    FROM bill_items bi
    WHERE bi.bill_id IN (SELECT id FROM sales_bills)
    GROUP BY bi.item_name
    ORDER BY qty DESC
  )
  SELECT COALESCE(
    (SELECT json_agg(json_build_object(
      'item_name', ia.item_name,
      'qty', ia.qty,
      'revenue', ia.revenue
    )) FROM item_agg ia),
    '[]'::json
  ) INTO result;

  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_analytics_item_performance(uuid, uuid, timestamptz, timestamptz, time, time) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_item_performance(uuid, uuid, timestamptz, timestamptz, time, time) TO authenticated, service_role;
