/**
 * Task 346: supply requests. A branch asks the Central Kitchen for items; the kitchen marks each one
 * sent or declined. Everything goes through database functions that check the login and branch, so
 * neither side reads the tables itself.
 */
import { supabase } from '@/lib/pos/supabase';
import { getTenantContext } from '@/lib/pos/tenant-context';
import { kitchenBranch } from '@/lib/pos/kitchen-service';
import { OFFLINE_LOAD_TEXT, isOfflineError } from '@/lib/pos/kitchen-utils';
import type { ServiceResult } from '@/lib/pos/kitchen-types';
import { parseSupplyItems, parseSupplyList, parseSupplyRequest, type SupplyItem, type SupplyList, type SupplyRequest } from '@/lib/pos/supply-utils';

function scope(): { p_tenant_id: string; p_branch_id: string } {
  const { tenant_id, branch_id } = getTenantContext();
  return { p_tenant_id: tenant_id, p_branch_id: branch_id };
}
const kitchenScope = (): { p_tenant_id: string; p_branch_id: string } => ({ p_tenant_id: getTenantContext().tenant_id, p_branch_id: kitchenBranch().id });

/** What went wrong, in the app's own words; a database message is never shown as it is. */
export function supplyError(error: unknown, write: boolean): string {
  const r = typeof error === 'object' && error !== null ? (error as { code?: unknown; message?: unknown }) : {};
  const message = typeof r.message === 'string' ? r.message : '';
  if (r.code === 'PGRST202' || r.code === '42P01') return 'Supply requests are not on this database yet.';
  if (message.includes('SUPPLY_CLOSED')) return 'This request has already been answered. Refresh to see it.';
  if (message.includes('SUPPLY_NOT_ALLOWED')) return 'Your login cannot do this.';
  if (message.includes('SUPPLY_NO_KITCHEN')) return 'No Central Kitchen is set up.';
  if (message.includes('SUPPLY_INVALID')) return 'Check the items and quantities.';
  if (isOfflineError(message)) return write ? 'No connection. Check the list before sending again.' : OFFLINE_LOAD_TEXT;
  return write ? 'Unable to save. Refresh before trying again.' : 'Unable to load supply requests. Please retry.';
}

async function call<T>(fn: string, args: Record<string, unknown>, parse: (v: unknown) => T, write = false): Promise<ServiceResult<T>> {
  try {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) return { data: null, error: supplyError(error, write) };
    return { data: parse(data), error: null };
  } catch (error) {
    return { data: null, error: supplyError(error, write) };
  }
}

export const fetchSupplyItems = (): Promise<ServiceResult<SupplyItem[]>> => call('kitchen_supply_catalog', scope(), parseSupplyItems);

export const fetchMySupplyRequests = (): Promise<ServiceResult<SupplyRequest[]>> =>
  call('kitchen_supply_mine', scope(), (v) => (Array.isArray(v) ? v.map(parseSupplyRequest) : []));

/** `key` stays the same while one request is being typed, so a retry saves it once. */
export function saveSupplyRequest(input: { id: string | null; key: string; note: string; lines: { itemId: string; qty: number }[] }): Promise<ServiceResult<SupplyRequest>> {
  const { p_tenant_id, p_branch_id } = scope();
  return call('kitchen_supply_save', {
    p: {
      tenant_id: p_tenant_id, branch_id: p_branch_id, id: input.id, request_key: input.key, note: input.note.trim() || null,
      lines: input.lines.map((l) => ({ item_id: l.itemId, qty: l.qty })),
    },
  }, parseSupplyRequest, true);
}

export const cancelSupplyRequest = (id: string): Promise<ServiceResult<SupplyRequest>> =>
  call('kitchen_supply_cancel', { ...scope(), p_request_id: id }, parseSupplyRequest, true);

export const fetchKitchenSupply = (): Promise<ServiceResult<SupplyList>> => call('kitchen_supply_list', kitchenScope(), parseSupplyList);

export const closeSupplyRequest = (id: string, status: 'sent' | 'declined'): Promise<ServiceResult<SupplyRequest>> =>
  call('kitchen_supply_close', { ...kitchenScope(), p_request_id: id, p_status: status }, parseSupplyRequest, true);
