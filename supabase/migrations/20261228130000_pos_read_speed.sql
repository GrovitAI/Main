-- Task 381: the POS reads that scan many rows are faster.
--
-- The read policy of orders, kitchen tickets, their items, stock batches and about twenty more tables
-- asked auth_can_access_branch(tenant_id, branch_id) once per ROW, and that helper looks the signed-in
-- person up several times. On Egmore's production data that was 1.1 s for 2,550 orders, 1.4 s for
-- 2,737 kitchen tickets, 2.9 s for a month of order items and 1.2 s for stock batches; the bills table,
-- which already uses the cheap form below, read 2,549 rows in 0.18 s.
--
-- The helper's own body is: the row's tenant is the person's tenant AND (the person is tenant-wide OR
-- the row's branch is the person's branch). Each part here is wrapped in (SELECT ...) so Postgres works
-- it out once per query instead of once per row. The test is the same, so a person sees exactly the
-- rows they saw before.
--
-- Only read (SELECT) policies that call auth_can_access_branch(x, y) change; writes, the manager
-- checks and every other policy are left alone. Running the file twice changes nothing the second time.

DO $$
DECLARE
  p record;
  fixed text;
BEGIN
  FOR p IN
    SELECT c.relname AS tbl, pol.polname AS name, pg_get_expr(pol.polqual, pol.polrelid) AS q
      FROM pg_policy pol
      JOIN pg_class c ON c.oid = pol.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND pol.polcmd = 'r'
       AND pg_get_expr(pol.polqual, pol.polrelid) LIKE '%auth_can_access_branch(%'
  LOOP
    fixed := regexp_replace(
      p.q,
      'auth_can_access_branch\(([a-z_]+(\.[a-z_]+)?), ([a-z_]+(\.[a-z_]+)?)\)',
      '(\1 = (SELECT public.auth_tenant_id()) AND ((SELECT public.auth_is_tenant_wide()) OR \3 = (SELECT public.auth_branch_id())))',
      'g');
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', p.name, p.tbl, fixed);
  END LOOP;
END $$;
