-- Task 366: each branch's opening and closing times decide the day a sale counts on.
-- With times set, the business day changes over halfway through the closed hours; a branch
-- with none keeps 02:30. The two daily sales reports follow the same rule (the app's
-- version of it is dayStartMinutes in src/lib/pos/reporting-utils.ts).
-- Only the owner sets the times: the existing branches policies already limit updates to owners.

ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS opens_at time;
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS closes_at time;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'branches_business_hours_check' AND conrelid = 'public.branches'::regclass) THEN
    ALTER TABLE public.branches ADD CONSTRAINT branches_business_hours_check
      CHECK ((opens_at IS NULL AND closes_at IS NULL) OR (opens_at IS NOT NULL AND closes_at IS NOT NULL AND opens_at <> closes_at));
  END IF;
END $$;

-- How long after midnight a business day starts.
CREATE OR REPLACE FUNCTION public.business_day_start(p_opens time, p_closes time)
 RETURNS interval
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $$
  SELECT CASE WHEN p_opens IS NULL OR p_closes IS NULL THEN make_interval(mins => 150)
              ELSE make_interval(mins => t.o - ((t.o - t.c + 1440) % 1440) / 2) END
  FROM (SELECT (extract(hour FROM p_opens) * 60 + extract(minute FROM p_opens))::int AS o,
               (extract(hour FROM p_closes) * 60 + extract(minute FROM p_closes))::int AS c) t
$$;
REVOKE ALL ON FUNCTION public.business_day_start(time, time) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.business_day_start(time, time) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_analytics_sales_trend(p_tenant_id uuid, p_branch_id uuid, p_start_ts timestamp with time zone, p_end_ts timestamp with time zone, p_timezone text DEFAULT 'Asia/Kolkata'::text)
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
REVOKE ALL ON FUNCTION public.get_analytics_sales_trend(uuid, uuid, timestamptz, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_sales_trend(uuid, uuid, timestamptz, timestamptz, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_finance_daily_series(p_tenant_id uuid, p_branch_id uuid, p_start_ts timestamp with time zone, p_end_ts timestamp with time zone, p_start_date date, p_end_date date, p_timezone text DEFAULT 'Asia/Kolkata'::text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  result json;
BEGIN
  WITH days AS (
    SELECT d::date AS business_date
    FROM generate_series(p_start_date, p_end_date, interval '1 day') d
  ),
  paid_bills AS (
    SELECT b.id,
           (((b.settled_at AT TIME ZONE p_timezone) - public.business_day_start(br.opens_at, br.closes_at))::date) AS business_date
    FROM public.bills b
    LEFT JOIN public.branches br ON br.id = b.branch_id
    WHERE b.tenant_id = p_tenant_id
      AND (p_branch_id IS NULL OR b.branch_id = p_branch_id)
      AND b.status = 'paid'
      AND NOT (b.discount_type = 'percent' AND b.discount_value = 100)
      AND b.settled_at >= p_start_ts AND b.settled_at < p_end_ts
  ),
  rev AS (
    SELECT b.business_date, SUM(s.amount) AS revenue, COUNT(DISTINCT b.id) AS orders
    FROM public.settlements s
    JOIN paid_bills b ON b.id = s.bill_id
    WHERE s.tenant_id = p_tenant_id
      AND (p_branch_id IS NULL OR s.branch_id = p_branch_id)
    GROUP BY b.business_date
  ),
  accts AS (
    SELECT a.id
    FROM public.finance_accounts a
    WHERE a.tenant_id = p_tenant_id
      AND a.kind = 'branch'
      AND (p_branch_id IS NULL OR a.branch_id = p_branch_id)
  ),
  led AS (
    SELECT e.transaction_date AS business_date,
           SUM(CASE WHEN e.kind = 'expense' THEN e.amount_paise ELSE 0 END) / 100.0 AS expenses,
           SUM(CASE WHEN e.kind = 'income'
                     AND (p_branch_id IS NOT NULL OR e.counterparty_account_id IS NULL)
                    THEN e.amount_paise ELSE 0 END) / 100.0                          AS other_income
    FROM public.finance_entries e
    LEFT JOIN public.finance_catalog c ON c.id = e.category_id
    WHERE e.tenant_id = p_tenant_id
      AND e.status = 'recorded'
      AND e.kind IN ('income', 'expense')
      AND e.account_id IN (SELECT id FROM accts)
      AND e.transaction_date >= p_start_date AND e.transaction_date <= p_end_date
      AND NOT COALESCE(c.is_system, false)
    GROUP BY e.transaction_date
  )
  SELECT COALESCE(json_agg(json_build_object(
    'date',     to_char(d.business_date, 'YYYY-MM-DD'),
    'revenue',  ROUND((COALESCE(r.revenue, 0) + COALESCE(l.other_income, 0))::numeric, 2),
    'orders',   COALESCE(r.orders, 0),
    'expenses', ROUND(COALESCE(l.expenses, 0)::numeric, 2),
    'net',      ROUND((COALESCE(r.revenue, 0) + COALESCE(l.other_income, 0) - COALESCE(l.expenses, 0))::numeric, 2)
  ) ORDER BY d.business_date), '[]'::json)
  INTO result
  FROM days d
  LEFT JOIN rev r ON r.business_date = d.business_date
  LEFT JOIN led l ON l.business_date = d.business_date;

  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_finance_daily_series(uuid, uuid, timestamptz, timestamptz, date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_finance_daily_series(uuid, uuid, timestamptz, timestamptz, date, date, text) TO authenticated, service_role;
