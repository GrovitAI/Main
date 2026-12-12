-- Task 365: cashiers can change the menu, as managers can: add an item, change its name, price or
-- category, mark it sold out, remove it, and add a category.
--
--   * auth_can_edit_menu is owner, admin, manager and cashier. auth_is_manager is left alone, so
--     nothing else opens up.
--   * A cashier writes only their own branch's rows (auth_can_write_shared, as before).
--   * Deleting rows outright, and changing a category, stay with managers; the app does neither
--     from the Menu.
-- Idempotent.

CREATE OR REPLACE FUNCTION public.auth_can_edit_menu()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT coalesce((SELECT role FROM public.auth_staff_row()) IN ('owner', 'admin', 'manager', 'cashier'), false); $$;

REVOKE ALL ON FUNCTION public.auth_can_edit_menu() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auth_can_edit_menu() TO authenticated, service_role;

DROP POLICY IF EXISTS products_insert ON public.products;
CREATE POLICY products_insert ON public.products FOR INSERT TO authenticated
  WITH CHECK (public.auth_can_write_shared(tenant_id, branch_id) AND public.auth_can_edit_menu());

DROP POLICY IF EXISTS products_update ON public.products;
CREATE POLICY products_update ON public.products FOR UPDATE TO authenticated
  USING (public.auth_can_write_shared(tenant_id, branch_id) AND public.auth_can_edit_menu())
  WITH CHECK (public.auth_can_write_shared(tenant_id, branch_id) AND public.auth_can_edit_menu());

DROP POLICY IF EXISTS categories_insert ON public.categories;
CREATE POLICY categories_insert ON public.categories FOR INSERT TO authenticated
  WITH CHECK (public.auth_can_write_shared(tenant_id, branch_id) AND public.auth_can_edit_menu());
