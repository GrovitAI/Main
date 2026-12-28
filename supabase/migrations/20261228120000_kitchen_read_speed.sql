-- Task 380: the kitchen reads faster.
--
-- Every kitchen read policy asked kitchen_can_use(tenant_id, branch_id) once per ROW. That function
-- looks the signed-in person up through several security-definer helpers, so a page of 500 entries
-- cost about 1.3 seconds (their lines the same again), and the kitchen home waited several seconds
-- for its lists. The answer is the same for every row of a branch, so it is now worked out once per
-- query: kitchen_usable_branches() lists the (tenant, branch) pairs the caller may use, and a read
-- policy keeps a row when its pair is in that list. A person sees exactly the rows they saw before:
-- the list is built by calling kitchen_can_use itself for each branch.
--
-- Only the read policies whose test is exactly kitchen_can_use(tenant_id, branch_id) change. Policies
-- that test a named permission (kitchen_can(..., 'money.view') and the like) and every write policy
-- are left alone. Running the file twice changes nothing the second time.

CREATE OR REPLACE FUNCTION public.kitchen_usable_branches()
RETURNS TABLE (tenant_id uuid, branch_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.tenant_id, b.id
    FROM public.branches b
   WHERE public.kitchen_can_use(b.tenant_id, b.id)
$$;

REVOKE ALL ON FUNCTION public.kitchen_usable_branches() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.kitchen_usable_branches() FROM anon;
GRANT EXECUTE ON FUNCTION public.kitchen_usable_branches() TO authenticated, service_role;

DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT c.relname AS tbl, pol.polname AS name
      FROM pg_policy pol
      JOIN pg_class c ON c.oid = pol.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname LIKE 'kitchen\_%'
       AND pol.polcmd = 'r'
       AND pg_get_expr(pol.polqual, pol.polrelid) = 'kitchen_can_use(tenant_id, branch_id)'
  LOOP
    EXECUTE format(
      'ALTER POLICY %I ON public.%I USING ((tenant_id, branch_id) IN (SELECT u.tenant_id, u.branch_id FROM public.kitchen_usable_branches() u))',
      p.name, p.tbl);
  END LOOP;
END $$;
