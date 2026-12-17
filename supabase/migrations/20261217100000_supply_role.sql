-- ============================================================================
-- Task 370: a `supply` staff role. A login at a branch that does one thing:
-- asks the Central Kitchen for supplies and checks what arrives. It sees the
-- Supply screen and Settings, and nothing else.
--
-- Three changes, none of which touches a row:
--   1. the staff role check gains 'supply';
--   2. kitchen_supply_outlet_ok (the one gate every branch-side supply function
--      passes through) lets the role in, for its own branch only, as for a cashier;
--   3. push_tokens counts a supply login among the cashiers, so it hears the
--      same "send your stock request" reminders a branch's cashier does.
--
-- Idempotent: the constraint is dropped and re-added, both functions are
-- CREATE OR REPLACE.
-- ============================================================================

ALTER TABLE public.staff DROP CONSTRAINT IF EXISTS chk_staff_role;
ALTER TABLE public.staff ADD CONSTRAINT chk_staff_role
  CHECK (role = ANY (ARRAY['owner', 'admin', 'manager', 'cashier', 'kitchen', 'accountant', 'supply']));

-- May this login ask for supplies for this branch? A branch of its own, never the kitchen itself.
CREATE OR REPLACE FUNCTION public.kitchen_supply_outlet_ok(p_tenant_id uuid, p_outlet_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(auth.uid() IS NOT NULL
    AND public.auth_can_access_branch(p_tenant_id, p_outlet_id)
    AND public.auth_role() IN ('owner', 'admin', 'manager', 'cashier', 'kitchen', 'supply')
    AND EXISTS (SELECT 1 FROM public.branches b WHERE b.id = p_outlet_id AND b.tenant_id = p_tenant_id
      AND b.is_active AND coalesce(b.branch_type, '') NOT IN ('CENTRAL_KITCHEN', 'WAREHOUSE')), false);
$$;

-- The phones of a tenant's staff with one of these roles, by the staff record as it is now, so a
-- login that has been switched off or moved stops or follows at once. A supply login goes wherever
-- a cashier does.
CREATE OR REPLACE FUNCTION public.push_tokens(p_tenant_id uuid, p_roles text[], p_branch_id uuid DEFAULT NULL)
RETURNS text[] LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(array_agg(d.token ORDER BY d.token), '{}'::text[])
    FROM public.push_devices d
    CROSS JOIN LATERAL (
      SELECT s.tenant_id, s.branch_id, s.role::text AS role FROM public.staff s
       WHERE s.auth_user_id = d.auth_user_id AND s.status = 'active' AND s.deleted_at IS NULL
       ORDER BY s.created_at LIMIT 1) st
   WHERE st.tenant_id = p_tenant_id
     AND (st.role = ANY (p_roles) OR (st.role = 'supply' AND 'cashier' = ANY (p_roles)))
     AND (p_branch_id IS NULL OR st.branch_id = p_branch_id);
$$;

REVOKE ALL ON FUNCTION public.kitchen_supply_outlet_ok(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kitchen_supply_outlet_ok(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.push_tokens(uuid, text[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_tokens(uuid, text[], uuid) TO service_role;
