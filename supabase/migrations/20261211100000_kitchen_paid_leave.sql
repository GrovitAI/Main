-- Task 363: paid leave days a month are set for each person. Until now everyone had two.
--
--   * kitchen_staff_salary.paid_leave_days is 2 unless changed, so nobody's figures move until it
--     is set. The app works a month out when it is opened, so a change applies to every month.
--   * kitchen_set_staff_paid_leave changes it, for the same logins that may set the salary. The
--     salary has to be set first.
--   * kitchen_salary_month returns it with each person.
-- Idempotent.

ALTER TABLE public.kitchen_staff_salary
  ADD COLUMN IF NOT EXISTS paid_leave_days smallint NOT NULL DEFAULT 2 CHECK (paid_leave_days BETWEEN 0 AND 31);

CREATE OR REPLACE FUNCTION public.kitchen_set_staff_paid_leave(p_tenant_id uuid, p_branch_id uuid, p_roster_id uuid, p_days integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text;
BEGIN
  PERFORM public.kitchen_require(p_tenant_id, p_branch_id, 'money.view');
  PERFORM public.kitchen_require(p_tenant_id, p_branch_id, 'setup.roster');
  SELECT r.name INTO v_name FROM public.kitchen_staff_roster r WHERE r.id = p_roster_id AND r.tenant_id = p_tenant_id AND r.branch_id = p_branch_id;
  IF NOT FOUND OR p_days IS NULL OR p_days < 0 OR p_days > 31 THEN
    RAISE EXCEPTION 'KITCHEN_INVALID' USING ERRCODE = '22023';
  END IF;
  UPDATE public.kitchen_staff_salary s SET paid_leave_days = p_days, updated_by = public.kitchen_actor_name(), updated_at = now()
   WHERE s.tenant_id = p_tenant_id AND s.branch_id = p_branch_id AND s.roster_id = p_roster_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KITCHEN_INVALID' USING ERRCODE = '22023';
  END IF;
  PERFORM public.kitchen_audit(p_tenant_id, p_branch_id, 'salary_changed', 'staff', p_roster_id, NULL, NULL,
    jsonb_build_object('name', v_name, 'paid_leave_days', p_days));
  RETURN jsonb_build_object('roster_id', p_roster_id, 'paid_leave_days', p_days);
END $$;

-- As in 20261119110000, plus paid_leave_days.
CREATE OR REPLACE FUNCTION public.kitchen_salary_month(p_tenant_id uuid, p_branch_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.kitchen_require(p_tenant_id, p_branch_id, 'money.view');
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 31 THEN
    RAISE EXCEPTION 'KITCHEN_INVALID' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object(
    'from', p_from, 'to', p_to,
    'staff', coalesce((
      WITH att AS (
        SELECT a.roster_id,
               count(*) FILTER (WHERE a.status = 'present') AS present,
               count(*) FILTER (WHERE a.status = 'half_day') AS half_day,
               count(*) FILTER (WHERE a.status = 'leave') AS leave_days,
               count(*) FILTER (WHERE a.status = 'absent') AS absent
          FROM public.kitchen_attendance a
         WHERE a.tenant_id = p_tenant_id AND a.branch_id = p_branch_id AND a.attendance_date BETWEEN p_from AND p_to
         GROUP BY a.roster_id
      ), pay AS (
        SELECT e.roster_id,
               coalesce(sum(e.amount_paise) FILTER (WHERE lower(e.category) LIKE '%advance%'), 0) AS advances_paise,
               coalesce(sum(e.amount_paise) FILTER (WHERE lower(e.category) NOT LIKE '%advance%'), 0) AS paid_paise
          FROM public.kitchen_entries e
         WHERE e.tenant_id = p_tenant_id AND e.branch_id = p_branch_id AND e.type = 'spent' AND e.voided_at IS NULL
           AND e.roster_id IS NOT NULL AND e.entry_date BETWEEN p_from AND p_to
         GROUP BY e.roster_id
      )
      SELECT jsonb_agg(jsonb_build_object(
               'roster_id', r.id, 'name', r.name, 'job_title', r.job_title, 'is_active', r.is_active,
               'monthly_salary_paise', s.monthly_salary_paise,
               'paid_leave_days', coalesce(s.paid_leave_days, 2),
               'present', coalesce(att.present, 0), 'half_day', coalesce(att.half_day, 0),
               'leave', coalesce(att.leave_days, 0), 'absent', coalesce(att.absent, 0),
               'advances_paise', coalesce(pay.advances_paise, 0), 'paid_paise', coalesce(pay.paid_paise, 0))
             ORDER BY r.name)
        FROM public.kitchen_staff_roster r
        LEFT JOIN att ON att.roster_id = r.id
        LEFT JOIN pay ON pay.roster_id = r.id
        LEFT JOIN public.kitchen_staff_salary s ON s.tenant_id = r.tenant_id AND s.branch_id = r.branch_id AND s.roster_id = r.id
       WHERE r.tenant_id = p_tenant_id AND r.branch_id = p_branch_id
         AND (r.is_active OR att.roster_id IS NOT NULL OR pay.roster_id IS NOT NULL)
    ), '[]'::jsonb),
    -- Salaries paid before they named a person, so the month's total still adds up.
    'unassigned_paid_paise', coalesce((
      SELECT sum(e.amount_paise) FROM public.kitchen_entries e
       WHERE e.tenant_id = p_tenant_id AND e.branch_id = p_branch_id AND e.type = 'spent' AND e.voided_at IS NULL
         AND e.roster_id IS NULL AND lower(btrim(e.category)) IN ('salaries', 'salary') AND e.entry_date BETWEEN p_from AND p_to), 0)
  );
END $$;

REVOKE ALL ON FUNCTION public.kitchen_set_staff_paid_leave(uuid, uuid, uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kitchen_salary_month(uuid, uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kitchen_set_staff_paid_leave(uuid, uuid, uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_salary_month(uuid, uuid, date, date) TO authenticated, service_role;
