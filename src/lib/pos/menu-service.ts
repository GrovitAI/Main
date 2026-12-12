import { supabase } from './supabase';
import { getTenantContext } from './tenant-context';
import type { ServiceResult } from './settlement-service';
import type { Category, Product } from './products-service';

export type MenuProduct = Product & {
  is_active: boolean;
  updated_at?: string;
};

/** What a change needs of an item: its id and the branch it is filed under. */
type ItemRef = Pick<MenuProduct, 'id' | 'branch_id'>;

/**
 * Every active item on the menu. Task 365: there is one menu for all branches, the same list the
 * till bills from, so this is not filtered by branch. A change to an item filters by the branch
 * that item is filed under, which need not be the signed-in one.
 */
export async function fetchActiveProducts(): Promise<ServiceResult<MenuProduct[]>> {
  try {
    const { tenant_id } = getTenantContext();

    const { data, error } = await supabase
      .from('products')
      .select('*')
      .eq('tenant_id', tenant_id)
      .eq('is_active', true)
      .order('name', { ascending: true });

    if (error) {
      return { data: null, error: 'Unable to load menu products.' };
    }

    return { data: (data ?? []) as MenuProduct[], error: null };
  } catch {
    return { data: null, error: 'Unable to load menu products.' };
  }
}

/**
 * Instantly toggles the is_available status of a product.
 */
export async function toggleProductAvailability(
  item: ItemRef,
  nextStatus: boolean
): Promise<ServiceResult<MenuProduct>> {
  try {
    const { tenant_id } = getTenantContext();

    const { data, error } = await supabase
      .from('products')
      .update({
        is_available: nextStatus,
      })
      .eq('id', item.id)
      .eq('tenant_id', tenant_id)
      .eq('branch_id', item.branch_id)
      .select('*')
      .single();

    if (error) {
      return { data: null, error: 'Unable to toggle product availability.' };
    }

    return { data: data as MenuProduct, error: null };
  } catch {
    return { data: null, error: 'Unable to toggle product availability.' };
  }
}

/**
 * Adds an item to the menu. It is filed under the signed-in branch and every branch sells it.
 */
export async function addProduct(
  input: Pick<MenuProduct, 'name' | 'price' | 'category_id' | 'is_available' | 'inventory_tracking_enabled' | 'recipe_id'>
): Promise<ServiceResult<MenuProduct>> {
  try {
    const { tenant_id, branch_id } = getTenantContext();

    const { data: existing } = await supabase
      .from('products')
      .select('id')
      .eq('tenant_id', tenant_id)
      .eq('is_active', true)
      .ilike('name', input.name.trim())
      .limit(1);

    if (existing && existing.length > 0) {
      return { data: null, error: 'A product with this name already exists.' };
    }

    const payload = {
      tenant_id,
      branch_id,
      name: input.name,
      price: Number(input.price),
      category_id: input.category_id,
      is_available: input.is_available,
      is_active: true,
      inventory_tracking_enabled: !!input.inventory_tracking_enabled,
      recipe_id: input.recipe_id || null,
    };

    const { data, error } = await supabase
      .from('products')
      .insert(payload)
      .select('*')
      .single();

    if (error) {
      return { data: null, error: 'Unable to create product.' };
    }

    return { data: data as MenuProduct, error: null };
  } catch {
    return { data: null, error: 'Unable to create product.' };
  }
}

/**
 * Updates details of an existing product.
 */
export async function updateProduct(
  item: ItemRef,
  input: Pick<MenuProduct, 'name' | 'price' | 'category_id' | 'is_available' | 'inventory_tracking_enabled' | 'recipe_id'>,
  /** The item's name before this change. A save that keeps the name skips the duplicate check, so
   *  an item that already shares its name with another (older menus have a few) can still change
   *  its price (task 276). */
  options: { previousName?: string } = {}
): Promise<ServiceResult<MenuProduct>> {
  try {
    const { tenant_id } = getTenantContext();

    const sameName = options.previousName !== undefined
      && options.previousName.trim().toLowerCase() === input.name.trim().toLowerCase();
    if (!sameName) {
      const { data: existing } = await supabase
        .from('products')
        .select('id')
        .eq('tenant_id', tenant_id)
        .eq('is_active', true)
        .neq('id', item.id)
        .ilike('name', input.name.trim())
        .limit(1);

      if (existing && existing.length > 0) {
        return { data: null, error: 'A product with this name already exists.' };
      }
    }

    const payload = {
      name: input.name,
      price: Number(input.price),
      category_id: input.category_id,
      is_available: input.is_available,
      inventory_tracking_enabled: !!input.inventory_tracking_enabled,
      recipe_id: input.recipe_id || null,
    };

    const { data, error } = await supabase
      .from('products')
      .update(payload)
      .eq('id', item.id)
      .eq('tenant_id', tenant_id)
      .eq('branch_id', item.branch_id)
      .select('*')
      .single();

    if (error) {
      return { data: null, error: 'Unable to update product details.' };
    }

    return { data: data as MenuProduct, error: null };
  } catch {
    return { data: null, error: 'Unable to update product details.' };
  }
}

/**
 * Soft deletes/archives a product.
 */
export async function archiveProduct(item: ItemRef): Promise<ServiceResult<void>> {
  try {
    const { tenant_id } = getTenantContext();

    const { error } = await supabase
      .from('products')
      .update({
        is_active: false,
      })
      .eq('id', item.id)
      .eq('tenant_id', tenant_id)
      .eq('branch_id', item.branch_id);

    if (error) {
      return { data: null, error: 'Unable to archive product.' };
    }

    return { data: undefined, error: null };
  } catch {
    return { data: null, error: 'Unable to archive product.' };
  }
}
