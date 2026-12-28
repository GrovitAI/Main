/**
 * Central Kitchen — Supabase service layer.
 *
 * Every function is try/catch, returns ServiceResult<T>, scopes by the
 * kitchen's tenant and branch, and never leaks a raw Supabase error. Entries
 * are posted through kitchen_post_entry so the entry, its lines, its matches
 * and the stock change in one transaction; lists are plain reads and writes
 * under row level security (supabase/migrations/20261004000100_central_kitchen.sql).
 */
import { supabase } from './supabase';
import { getTenantContext } from './tenant-context';
import { useSessionStore } from './use-session-store';
import { fromPaise, toPaise } from './finance-utils';
import { readEveryRow, uniqueById } from './kitchen-paging';
import { DEFAULT_KITCHEN_CATEGORIES, describeKitchenError } from './kitchen-utils';
import type {
  KitchenAllocation,
  KitchenCategory,
  KitchenEntry,
  KitchenEntryFilter,
  KitchenEntryLine,
  KitchenEntryType,
  KitchenItem,
  KitchenItemInput,
  KitchenMode,
  KitchenOpenDocument,
  KitchenParty,
  KitchenPartyBalance,
  KitchenPartyInput,
  KitchenPartyKind,
  KitchenParticular,
  KitchenUnit,
  KitchenVendorItem,
  PostEntryInput,
  ServiceResult,
} from './kitchen-types';

// ─── Internal helpers ─────────────────────────────────────────────────────────

type PgError = { code?: string; message?: string; details?: string } | null;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function toNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function explain(error: PgError | unknown, fallback: string): string {
  const e = isRecord(error) ? error : null;
  const code = typeof e?.code === 'string' ? e.code : '';
  const message = typeof e?.message === 'string' ? e.message : '';
  console.error('[kitchen-service]', code || 'UNKNOWN', message);
  if (code === 'PGRST202' || code === '42883') return 'The kitchen update is not on this database yet.';
  if (code === '42P01') return 'The kitchen tables are not on this database yet.';
  return describeKitchenError(`${code} ${message}`, fallback);
}

/**
 * The branch whose books these are: the kitchen login's own branch, or, for
 * the owner or an admin opening the kitchen from the full app, the branch
 * marked as the central kitchen (their own branch when there is none).
 */
export function kitchenBranch(): { id: string; name: string } {
  const session = useSessionStore.getState().session;
  const { branch_id } = getTenantContext();
  if (session && session.role !== 'kitchen') {
    const kitchen = session.accessibleBranches.find((b) => b.branch_type === 'CENTRAL_KITCHEN' || b.branch_type === 'WAREHOUSE');
    if (kitchen) return { id: kitchen.id, name: kitchen.name };
  }
  return { id: branch_id, name: session?.branchName ?? 'Central Kitchen' };
}

function scope(): { tenant_id: string; branch_id: string } {
  const { tenant_id } = getTenantContext();
  return { tenant_id, branch_id: kitchenBranch().id };
}

function actorName(): string {
  return useSessionStore.getState().session?.displayName?.trim() || 'Staff';
}

const ITEM_COLUMNS = 'id, name, item_kind, unit, sell_price_paise, cost_price_paise, packing_price_paise, category_id, stock, is_active, updated_at';
/** Before migration 20261102100000 there is no category or packing; the list still loads without them. */
const ITEM_COLUMNS_BEFORE_CATALOG = 'id, name, item_kind, unit, sell_price_paise, cost_price_paise, stock, is_active, updated_at';
/** Before migration 20261014100200 there is no cost column; the list still loads, without costs. */
const ITEM_COLUMNS_BEFORE_COST = 'id, name, item_kind, unit, sell_price_paise, stock, is_active, updated_at';
const PARTY_COLUMNS = 'id, kind, name, phone, is_active, opening_paise, purchase_category_id';
const ENTRY_COLUMNS =
  'id, type, entry_date, party_id, item_id, qty, from_qty, amount_paise, paid, mode, category, purchase_category_id, purchase_category_name, note, memo, created_by, created_by_id, created_at, voided_at, voided_by, void_reason, replaces_id, particular_id, category_id, subcategory, qty_unit, route_party_id, route_dir, roster_id, lines:kitchen_entry_lines(id, item_id, qty, price_paise, line_paise)';

const UNITS: readonly KitchenUnit[] = ['kg', 'L', 'pcs'];
const TYPES: readonly KitchenEntryType[] = ['sent', 'received', 'bought', 'paid', 'spent', 'made', 'count', 'issued', 'carried'];
const MODES: readonly KitchenMode[] = ['cash', 'upi', 'bank'];

function mapItem(row: Record<string, unknown>): KitchenItem {
  const unit = UNITS.find((u) => u === row.unit) ?? 'pcs';
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    item_kind: row.item_kind === 'finished_good' || (row.item_kind == null && row.sell_price_paise != null) ? 'finished_good' : 'raw_material',
    unit,
    sell_price: row.sell_price_paise === null || row.sell_price_paise === undefined ? null : fromPaise(toNumber(row.sell_price_paise)),
    cost_price: row.cost_price_paise === null || row.cost_price_paise === undefined ? null : fromPaise(toNumber(row.cost_price_paise)),
    packing_price: row.packing_price_paise === null || row.packing_price_paise === undefined ? null : fromPaise(toNumber(row.packing_price_paise)),
    category_id: toStringOrNull(row.category_id),
    stock: toNumber(row.stock),
    is_active: row.is_active !== false,
    updated_at: String(row.updated_at ?? ''),
  };
}

function mapParty(row: Record<string, unknown>): KitchenParty {
  return {
    purchase_category_id: toStringOrNull(row.purchase_category_id),
    id: String(row.id),
    kind: row.kind === 'vendor' ? 'vendor' : 'branch',
    name: String(row.name ?? ''),
    phone: toStringOrNull(row.phone),
    is_active: row.is_active !== false,
    opening: fromPaise(toNumber(row.opening_paise)),
  };
}

function mapLine(row: unknown): KitchenEntryLine | null {
  if (!isRecord(row)) return null;
  return {
    id: String(row.id),
    item_id: String(row.item_id),
    qty: toNumber(row.qty),
    price: fromPaise(toNumber(row.price_paise)),
    line_total: fromPaise(toNumber(row.line_paise)),
  };
}

function mapEntry(row: Record<string, unknown>): KitchenEntry {
  const type = TYPES.find((t) => t === row.type) ?? 'spent';
  const mode = MODES.find((m) => m === row.mode) ?? null;
  const lines = Array.isArray(row.lines) ? row.lines.map(mapLine).filter((l): l is KitchenEntryLine => l !== null) : [];
  return {
    purchase_category_id: toStringOrNull(row.purchase_category_id),
    purchase_category_name: toStringOrNull(row.purchase_category_name),
    id: String(row.id),
    type,
    entry_date: String(row.entry_date ?? ''),
    party_id: toStringOrNull(row.party_id),
    item_id: toStringOrNull(row.item_id),
    qty: row.qty === null || row.qty === undefined ? null : toNumber(row.qty),
    from_qty: row.from_qty === null || row.from_qty === undefined ? null : toNumber(row.from_qty),
    amount: fromPaise(toNumber(row.amount_paise)),
    paid: row.paid !== false,
    mode,
    category: toStringOrNull(row.category),
    note: toStringOrNull(row.note),
    memo: toStringOrNull(row.memo),
    created_by: String(row.created_by ?? 'Staff'),
    created_by_id: toStringOrNull(row.created_by_id),
    created_at: String(row.created_at ?? ''),
    voided_at: toStringOrNull(row.voided_at),
    voided_by: toStringOrNull(row.voided_by),
    void_reason: toStringOrNull(row.void_reason),
    replaces_id: toStringOrNull(row.replaces_id),
    share_of: toStringOrNull(row.share_of),
    particular_id: toStringOrNull(row.particular_id),
    category_id: toStringOrNull(row.category_id),
    subcategory: toStringOrNull(row.subcategory),
    qty_unit: UNITS.find((u) => u === row.qty_unit) ?? null,
    route_party_id: toStringOrNull(row.route_party_id),
    route_dir: row.route_dir === 'from' || row.route_dir === 'to' ? row.route_dir : null,
    roster_id: toStringOrNull(row.roster_id),
    lines,
  };
}

// ─── Items ────────────────────────────────────────────────────────────────────

export async function fetchKitchenItems(includeInactive = false): Promise<ServiceResult<KitchenItem[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    const read = (columns: string) => {
      const query = supabase.from('kitchen_items').select(columns).eq('tenant_id', tenant_id).eq('branch_id', branch_id).order('name');
      return includeInactive ? query : query.eq('is_active', true);
    };
    let { data, error } = await read(ITEM_COLUMNS);
    if (error?.code === '42703') ({ data, error } = await read(ITEM_COLUMNS_BEFORE_CATALOG));
    if (error?.code === '42703') ({ data, error } = await read(ITEM_COLUMNS_BEFORE_COST));
    if (error) return { data: null, error: explain(error, 'Unable to load the items.') };
    return { data: ((data ?? []) as unknown[]).filter(isRecord).map(mapItem), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the items.') };
  }
}

/** Creates an item, or changes its name, unit or price. Stock moves only through entries. */
export async function saveKitchenItem(input: KitchenItemInput, id?: string): Promise<ServiceResult<KitchenItem>> {
  try {
    const { tenant_id, branch_id } = scope();
    const name = input.name.trim();
    if (!name) return { data: null, error: 'Give the item a name.' };
    const fields = {
      name,
      ...(input.item_kind ? { item_kind: input.item_kind } : {}),
      unit: input.unit,
      sell_price_paise: input.sell_price === null ? null : toPaise(input.sell_price),
      ...(input.cost_price !== undefined ? { cost_price_paise: input.cost_price === null ? null : toPaise(input.cost_price) } : {}),
      ...(input.packing_price !== undefined ? { packing_price_paise: input.packing_price === null ? null : toPaise(input.packing_price) } : {}),
      ...(input.category_id !== undefined ? { category_id: input.category_id } : {}),
    };
    const query = id
      ? supabase.from('kitchen_items').update(fields).eq('id', id).eq('tenant_id', tenant_id).eq('branch_id', branch_id)
      : supabase.from('kitchen_items').insert({ ...fields, item_kind: input.item_kind ?? (input.sell_price === null ? 'raw_material' : 'finished_good'), tenant_id, branch_id, stock: input.opening_stock ?? 0 });
    const { data, error } = await query.select(ITEM_COLUMNS).single();
    if (error?.code === '23514' && error.message?.includes('KITCHEN_ITEM_CATEGORY')) return { data: null, error: 'Pick a category of this item’s type.' };
    if (error || !isRecord(data)) return { data: null, error: explain(error, 'Unable to save the item.') };
    return { data: mapItem(data), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to save the item.') };
  }
}

export async function setKitchenItemActive(id: string, isActive: boolean): Promise<ServiceResult<boolean>> {
  try {
    const { tenant_id, branch_id } = scope();
    const { data, error } = await supabase
      .from('kitchen_items')
      .update({ is_active: isActive })
      .eq('id', id)
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id)
      .select('id');
    if (error) return { data: false, error: explain(error, 'Unable to change the item.') };
    return { data: (data ?? []).length > 0, error: null };
  } catch (err) {
    return { data: false, error: explain(err, 'Unable to change the item.') };
  }
}

// ─── Branches and vendors ────────────────────────────────────────────────────

export async function fetchKitchenParties(kind?: KitchenPartyKind, includeInactive = false): Promise<ServiceResult<KitchenParty[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    let query = supabase.from('kitchen_parties').select(PARTY_COLUMNS).eq('tenant_id', tenant_id).eq('branch_id', branch_id).order('name');
    if (kind) query = query.eq('kind', kind);
    if (!includeInactive) query = query.eq('is_active', true);
    const { data, error } = await query;
    if (error) return { data: null, error: explain(error, 'Unable to load the list.') };
    return { data: (data ?? []).filter(isRecord).map(mapParty), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the list.') };
  }
}

export async function saveKitchenParty(input: KitchenPartyInput, id?: string): Promise<ServiceResult<KitchenParty>> {
  try {
    const { tenant_id, branch_id } = scope();
    const name = input.name.trim();
    if (!name) return { data: null, error: 'Type a name first.' };
    const fields: Record<string, unknown> = { name, phone: input.phone?.trim() || null };
    if (input.purchase_category_id !== undefined) fields.purchase_category_id = input.kind === 'vendor' ? input.purchase_category_id : null;
    if (input.opening !== undefined) fields.opening_paise = toPaise(input.opening);
    const query = id
      ? supabase.from('kitchen_parties').update(fields).eq('id', id).eq('tenant_id', tenant_id).eq('branch_id', branch_id)
      : supabase.from('kitchen_parties').insert({ ...fields, kind: input.kind, tenant_id, branch_id });
    const { data, error } = await query.select(PARTY_COLUMNS).single();
    if (error || !isRecord(data)) return { data: null, error: explain(error, 'Unable to save the name.') };
    return { data: mapParty(data), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to save the name.') };
  }
}

export async function setKitchenPartyActive(id: string, isActive: boolean): Promise<ServiceResult<boolean>> {
  try {
    const { tenant_id, branch_id } = scope();
    const { data, error } = await supabase
      .from('kitchen_parties')
      .update({ is_active: isActive })
      .eq('id', id)
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id)
      .select('id');
    if (error) return { data: false, error: explain(error, 'Unable to change the list.') };
    return { data: (data ?? []).length > 0, error: null };
  } catch (err) {
    return { data: false, error: explain(err, 'Unable to change the list.') };
  }
}

/** Task 295: the items each vendor usually supplies. Before migration 20261102100000, none. */
export async function fetchKitchenVendorItems(): Promise<ServiceResult<KitchenVendorItem[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    const { data, error } = await supabase.from('kitchen_vendor_items').select('party_id, item_id').eq('tenant_id', tenant_id).eq('branch_id', branch_id);
    if (error?.code === '42P01' || error?.code === 'PGRST205') return { data: [], error: null };
    if (error) return { data: null, error: explain(error, 'Unable to load the vendors’ items.') };
    return { data: (data ?? []).filter(isRecord).map((r) => ({ party_id: String(r.party_id), item_id: String(r.item_id) })), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the vendors’ items.') };
  }
}

/** Task 295: sets the items a vendor usually supplies: adds the new ones, removes the dropped ones. */
export async function setKitchenVendorItems(partyId: string, itemIds: readonly string[], before: readonly string[]): Promise<ServiceResult<boolean>> {
  try {
    const { tenant_id, branch_id } = scope();
    const added = itemIds.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !itemIds.includes(id));
    if (added.length) {
      const { error } = await supabase.from('kitchen_vendor_items').insert(added.map((item_id) => ({ tenant_id, branch_id, party_id: partyId, item_id })));
      if (error && error.code !== '23505') return { data: false, error: explain(error, 'Unable to save the vendor’s items.') };
    }
    if (removed.length) {
      const { error } = await supabase.from('kitchen_vendor_items').delete().eq('tenant_id', tenant_id).eq('branch_id', branch_id).eq('party_id', partyId).in('item_id', removed);
      if (error) return { data: false, error: explain(error, 'Unable to save the vendor’s items.') };
    }
    return { data: true, error: null };
  } catch (err) {
    return { data: false, error: explain(err, 'Unable to save the vendor’s items.') };
  }
}

/** Every branch's and vendor's give-and-take, from the database view. */
export async function fetchKitchenBalances(): Promise<ServiceResult<KitchenPartyBalance[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    const { data, error } = await supabase
      .from('kitchen_party_balances')
      .select('party_id, kind, name, phone, is_active, balance_paise, opening_paise, last_entry_date')
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id)
      .order('name');
    if (error) return { data: null, error: explain(error, 'Unable to load the balances.') };
    const rows = (data ?? []).filter(isRecord).map((row): KitchenPartyBalance => ({
      party_id: String(row.party_id),
      kind: row.kind === 'vendor' ? 'vendor' : 'branch',
      name: String(row.name ?? ''),
      phone: toStringOrNull(row.phone),
      is_active: row.is_active !== false,
      balance: fromPaise(toNumber(row.balance_paise)),
      opening: fromPaise(toNumber(row.opening_paise)),
      last_entry_date: toStringOrNull(row.last_entry_date),
    }));
    return { data: rows, error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the balances.') };
  }
}

/**
 * The pay-later buys (vendor) or sends (branch) that money can still be
 * matched against. While a payment is being edited, pass its id: what it
 * already covers counts as open again, so the form can offer it back.
 */
export async function fetchKitchenOpenDocuments(partyId: string, reopenPaymentId?: string): Promise<ServiceResult<KitchenOpenDocument[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    const reopen = new Map<string, number>();
    if (reopenPaymentId) {
      const allocations = await fetchKitchenAllocations(reopenPaymentId);
      if (allocations.error) return { data: null, error: allocations.error };
      for (const a of allocations.data ?? []) reopen.set(a.covers_id, a.amount);
    }
    const query = supabase
      .from('kitchen_open_documents')
      .select('entry_id, party_id, type, entry_date, amount_paise, covered_paise, open_paise')
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id)
      .eq('party_id', partyId);
    const { data, error } = await (reopenPaymentId ? query : query.gt('open_paise', 0)).order('entry_date', { ascending: true });
    if (error) return { data: null, error: explain(error, 'Unable to load what is open.') };
    const rows = (data ?? [])
      .filter(isRecord)
      .map((row): KitchenOpenDocument => {
        const id = String(row.entry_id);
        const reopened = reopen.get(id) ?? 0;
        return {
          entry_id: id,
          party_id: String(row.party_id),
          type: row.type === 'sent' || row.type === 'spent' || row.type === 'carried' ? row.type : 'bought',
          entry_date: String(row.entry_date ?? ''),
          amount: fromPaise(toNumber(row.amount_paise)),
          covered: Math.max(0, fromPaise(toNumber(row.covered_paise)) - reopened),
          open: fromPaise(toNumber(row.open_paise)) + reopened,
          reopened,
        };
      })
      .filter((d) => d.open > 0);
    return { data: rows, error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load what is open.') };
  }
}

/** What one payment is set against: the buys or sends it covers, with how much of each. */
export async function fetchKitchenAllocations(paymentId: string): Promise<ServiceResult<KitchenAllocation[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    const { data, error } = await supabase
      .from('kitchen_allocations')
      .select('payment_id, covers_id, amount_paise')
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id)
      .eq('payment_id', paymentId);
    if (error) return { data: null, error: explain(error, 'Unable to load the matches.') };
    const rows = (data ?? []).filter(isRecord).map((row): KitchenAllocation => ({
      payment_id: String(row.payment_id),
      covers_id: String(row.covers_id),
      amount: fromPaise(toNumber(row.amount_paise)),
    }));
    return { data: rows, error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the matches.') };
  }
}

// ─── Entries ─────────────────────────────────────────────────────────────────

/** Every entry that matches, newest day first. Only a caller that passes `limit` gets fewer. */
export async function fetchKitchenEntries(filter: KitchenEntryFilter = {}): Promise<ServiceResult<KitchenEntry[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    let columns = `share_of, ${ENTRY_COLUMNS}`;
    const page = (start: number, end: number) => {
      let query = supabase
        .from('kitchen_entries')
        .select(columns)
        .eq('tenant_id', tenant_id)
        .eq('branch_id', branch_id)
        .order('entry_date', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(start, end);
      if (filter.from) query = query.gte('entry_date', filter.from);
      if (filter.to) query = query.lte('entry_date', filter.to);
      if (filter.before) query = query.lt('entry_date', filter.before);
      if (filter.party_id) query = query.eq('party_id', filter.party_id);
      if (filter.item_id) query = query.eq('item_id', filter.item_id);
      if (filter.types && filter.types.length > 0) query = query.in('type', filter.types);
      if (!filter.includeVoided) query = query.is('voided_at', null);
      return query;
    };
    let { data, error } = await readEveryRow<unknown>(page, filter.limit);
    // Before migration 20261208100000 there are no shares; the entries still load.
    if (data === null && isRecord(error) && error.code === '42703') {
      columns = ENTRY_COLUMNS;
      ({ data, error } = await readEveryRow<unknown>(page, filter.limit));
    }
    if (data === null) return { data: null, error: explain(error, 'Unable to load the entries.') };
    return { data: uniqueById(data.filter(isRecord).map(mapEntry)), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the entries.') };
  }
}

/** Task 300: every stock entry dated from a day onwards, a page at a time, however many there are. */
export async function fetchKitchenStockEntries(from: string): Promise<ServiceResult<KitchenEntry[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    const all: KitchenEntry[] = [];
    const size = 500;
    for (let start = 0; ; start += size) {
      const { data, error } = await supabase
        .from('kitchen_entries')
        .select(ENTRY_COLUMNS)
        .eq('tenant_id', tenant_id)
        .eq('branch_id', branch_id)
        .in('type', ['sent', 'bought', 'issued', 'made', 'count'])
        .is('voided_at', null)
        .gte('entry_date', from)
        .order('id')
        .range(start, start + size - 1);
      if (error) return { data: null, error: explain(error, 'Unable to load the stock report.') };
      const rows = (data ?? []).filter(isRecord).map(mapEntry);
      all.push(...rows);
      if (rows.length < size) return { data: all, error: null };
    }
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the stock report.') };
  }
}

/** The latest entries that touched an item: its own made/count rows and the sends and buys it was on. */
export async function fetchKitchenItemEntries(itemId: string, limit = 100): Promise<ServiceResult<KitchenEntry[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    const latest = (columns: string) => supabase
      .from('kitchen_entries')
      .select(columns)
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id)
      .order('entry_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(limit);
    // Task 342: the database picks the latest entries with a line for the item. Asking for 100 of
    // its lines first, in no set order, could leave the newest ones out.
    const [own, onLines] = await Promise.all([
      latest(ENTRY_COLUMNS).eq('item_id', itemId),
      latest(`${ENTRY_COLUMNS}, matched:kitchen_entry_lines!inner(item_id)`).eq('matched.item_id', itemId),
    ]);
    const failed = own.error ?? onLines.error;
    if (failed) return { data: null, error: explain(failed, 'Unable to load the movements.') };
    const both: unknown[] = [...(own.data ?? []), ...(onLines.data ?? [])];
    const entries = uniqueById(both.filter(isRecord).map(mapEntry))
      .sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.created_at.localeCompare(a.created_at));
    return { data: entries.slice(0, limit), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the movements.') };
  }
}

const withLockReason = (payload: Record<string, unknown>, reason: string | null): Record<string, unknown> =>
  reason && reason.trim() ? { ...payload, lock_reason: reason.trim() } : payload;

/** The shape kitchen_post_entry and kitchen_edit_entry read: paise, not rupees. */
function entryPayload(input: PostEntryInput): Record<string, unknown> {
  const { branch_id } = scope();
  const payload: Record<string, unknown> = {
    branch_id,
    type: input.type,
    entry_date: input.entry_date ?? null,
    note: input.note ?? null,
    created_by: actorName(),
  };
  switch (input.type) {
    case 'sent':
    case 'bought':
      payload.party_id = input.party_id;
      payload.lines = input.lines.map((l) => ({ item_id: l.item_id, qty: l.qty, price_paise: toPaise(l.price) }));
      if (input.type === 'bought') {
        if (input.purchase_category_id !== undefined) payload.purchase_category_id = input.purchase_category_id;
        payload.paid = input.paid;
        payload.mode = input.paid ? input.mode ?? null : null;
      }
      break;
    case 'received':
    case 'paid':
      payload.party_id = input.party_id;
      payload.amount_paise = toPaise(input.amount);
      payload.mode = input.mode;
      if (input.covers && input.covers.length > 0) {
        payload.covers = input.covers.map((c) => ({ entry_id: c.entry_id, amount_paise: toPaise(c.amount) }));
      }
      break;
    case 'spent':
      payload.amount_paise = toPaise(input.amount);
      payload.mode = input.mode;
      payload.category = input.category;
      payload.memo = input.memo?.trim() || null;
      // Task 313: Pay later names the vendor; the database keeps no mode for it.
      if (input.paid === false) {
        payload.paid = false;
        payload.party_id = input.party_id ?? null;
        payload.mode = null;
      }
      if (input.shares) payload.shares = input.shares.map((s) => ({ party_id: s.party_id, amount_paise: toPaise(s.amount) }));
      if (input.spend) {
        // Task 279: the database files it under the category; the particular is the entry's note.
        const d = input.spend;
        if (d.particular_id) payload.particular_id = d.particular_id;
        payload.particular_name = d.particular_name;
        payload.category_id = d.category_id;
        if (d.qty !== null && d.qty_unit) { payload.qty = d.qty; payload.qty_unit = d.qty_unit; }
        if (d.route_party_id && d.route_dir) { payload.route_party_id = d.route_party_id; payload.route_dir = d.route_dir; }
        if (d.roster_id) payload.roster_id = d.roster_id;
      }
      break;
    case 'carried':
      payload.party_id = input.party_id;
      payload.amount_paise = toPaise(input.amount);
      break;
    case 'made':
    case 'count':
      payload.item_id = input.item_id;
      payload.qty = input.qty;
      break;
    case 'issued':
      payload.lines = input.lines.map((l) => ({ item_id: l.item_id, qty: l.qty }));
      break;
  }
  return payload;
}

/** `lockReason` is the owner's reason for changing a locked day; the database logs it. */
export async function postKitchenEntry(input: PostEntryInput, lockReason: string | null = null): Promise<ServiceResult<KitchenEntry>> {
  try {
    const { data, error } = await supabase.rpc('kitchen_post_entry', { p: withLockReason(entryPayload(input), lockReason) });
    if (error || !isRecord(data)) return { data: null, error: explain(error, 'Unable to save the entry.') };
    return { data: mapEntry({ ...data, lines: [] }), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to save the entry.') };
  }
}

/** Task 359: what a send answers when the branch has changed the request since the slip read it. */
export const REQUEST_CHANGED = 'The branch changed this request.';

/**
 * Task 350: records a send that answers a branch's request and marks that request sent, in one
 * step in the database, so neither happens without the other and it cannot be sent twice.
 */
export async function postKitchenSupplySend(requestId: string, input: Extract<PostEntryInput, { type: 'sent' }>, lockReason: string | null = null, seen: string | null = null): Promise<ServiceResult<KitchenEntry>> {
  try {
    // Task 359: the request as the slip read it; the database refuses if the branch changed it since.
    const p = { ...withLockReason(entryPayload(input), lockReason), ...(seen ? { seen_updated_at: seen } : {}) };
    const { data, error } = await supabase.rpc('kitchen_supply_send', { p_request_id: requestId, p });
    if (error && error.message.includes('SUPPLY_CHANGED')) return { data: null, error: REQUEST_CHANGED };
    if (error && error.message.includes('SUPPLY_CLOSED')) return { data: null, error: 'This request has already been answered. Check History before sending it again.' };
    if (error && error.message.includes('SUPPLY_NOT_ALLOWED')) return { data: null, error: 'Your login cannot do this.' };
    if (error || !isRecord(data)) return { data: null, error: explain(error, 'Unable to save the send.') };
    return { data: mapEntry({ ...data, lines: [] }), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to save the send.') };
  }
}

/**
 * Corrects an entry. The database voids the old one with the reason "Edited"
 * and posts this one in its place in a single transaction; payments that
 * covered the old buy or send carry over to the new one as far as its amount
 * allows. The kind of entry cannot change.
 */
export async function editKitchenEntry(id: string, input: PostEntryInput, lockReason: string | null = null): Promise<ServiceResult<KitchenEntry>> {
  try {
    const { data, error } = await supabase.rpc('kitchen_edit_entry', { p_entry_id: id, p: withLockReason(entryPayload(input), lockReason) });
    if (error || !isRecord(data)) return { data: null, error: explain(error, 'Unable to save the changes.') };
    return { data: mapEntry({ ...data, lines: [] }), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to save the changes.') };
  }
}

/**
 * Task 352: an expense and what branches owe towards it, saved together. `replaces` corrects an
 * earlier one: its shares are redone, or removed when none are given.
 */
export async function saveKitchenSplit(input: Extract<PostEntryInput, { type: 'spent' }>, replaces: string | null, lockReason: string | null = null): Promise<ServiceResult<KitchenEntry>> {
  try {
    const { data, error } = await supabase.rpc('kitchen_spent_split', { p: withLockReason(entryPayload(input), lockReason), p_replaces: replaces });
    if (error || !isRecord(data)) return { data: null, error: explain(error, 'Unable to save the expense.') };
    return { data: mapEntry({ ...data, lines: [] }), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to save the expense.') };
  }
}

/** Marks an entry void and puts back any stock it moved. */
export async function voidKitchenEntry(id: string, reason?: string | null): Promise<ServiceResult<KitchenEntry>> {
  try {
    const { data, error } = await supabase.rpc('kitchen_void_entry', { p_entry_id: id, p_reason: reason ?? null });
    if (error || !isRecord(data)) return { data: null, error: explain(error, 'Unable to delete the entry.') };
    return { data: mapEntry({ ...data, lines: [] }), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to delete the entry.') };
  }
}

// ─── Particulars (task 279) ──────────────────────────────────────────────────

const PARTICULAR_COLUMNS = 'id, name, category_id, is_active';

function mapParticular(row: Record<string, unknown>): KitchenParticular {
  return { id: String(row.id), name: String(row.name ?? ''), category_id: String(row.category_id ?? ''), is_active: row.is_active !== false };
}

/** What Spent entries have been for, each with the category it brings. */
export async function fetchKitchenParticulars(): Promise<ServiceResult<KitchenParticular[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    const { data, error } = await supabase.from('kitchen_particulars').select(PARTICULAR_COLUMNS)
      .eq('tenant_id', tenant_id).eq('branch_id', branch_id).eq('is_active', true).order('name').limit(2000);
    // Before migration 20261020100000 there is no list; Spent still works, without suggestions.
    if (error?.code === '42P01' || error?.code === 'PGRST205') return { data: [], error: null };
    if (error) return { data: null, error: explain(error, 'Unable to load the particulars.') };
    return { data: (data ?? []).filter(isRecord).map(mapParticular), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the particulars.') };
  }
}

/** Renames a particular, files it under another category, or archives it (is_active false). */
export async function updateKitchenParticular(id: string, fields: { name?: string; category_id?: string; is_active?: boolean }): Promise<ServiceResult<KitchenParticular>> {
  try {
    const { tenant_id, branch_id } = scope();
    const clean = fields.name === undefined ? undefined : fields.name.trim();
    if (clean !== undefined && (clean.length < 1 || clean.length > 80)) return { data: null, error: 'Use a name between 1 and 80 characters.' };
    const { data, error } = await supabase.from('kitchen_particulars')
      .update({ ...fields, ...(clean !== undefined ? { name: clean } : {}) })
      .eq('id', id).eq('tenant_id', tenant_id).eq('branch_id', branch_id)
      .select(PARTICULAR_COLUMNS).single();
    if (error || !isRecord(data)) return { data: null, error: error?.code === '23505' ? 'That particular is already in the list.' : explain(error, 'Unable to save the particular.') };
    return { data: mapParticular(data), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to save the particular.') };
  }
}

/** Adds a particular under a category, from the Categories page. */
export async function addKitchenParticular(name: string, categoryId: string): Promise<ServiceResult<KitchenParticular>> {
  try {
    const { tenant_id, branch_id } = scope();
    const clean = name.trim();
    if (clean.length < 1 || clean.length > 80) return { data: null, error: 'Use a name between 1 and 80 characters.' };
    const { data, error } = await supabase.from('kitchen_particulars')
      .insert({ tenant_id, branch_id, name: clean, category_id: categoryId })
      .select(PARTICULAR_COLUMNS).single();
    if (error || !isRecord(data)) return { data: null, error: error?.code === '23505' ? 'That particular is already in the list.' : explain(error, 'Unable to add the particular.') };
    return { data: mapParticular(data), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to add the particular.') };
  }
}

// ─── Expense categories ──────────────────────────────────────────────────────

const CATEGORY_COLUMNS = 'id, name, sort_order, is_active';

function mapCategory(row: Record<string, unknown>): KitchenCategory {
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    sort_order: toNumber(row.sort_order),
    is_active: row.is_active !== false,
  };
}

/**
 * The kitchen's expense categories, in its own order. A kitchen that has
 * none yet gets the usual ones written in, so the Spent screen is never
 * empty on day one; after that the list is whatever the kitchen makes it.
 */
export async function fetchKitchenCategories(includeInactive = false): Promise<ServiceResult<KitchenCategory[]>> {
  try {
    const { tenant_id, branch_id } = scope();
    const base = () => supabase.from('kitchen_categories').select(CATEGORY_COLUMNS).eq('tenant_id', tenant_id).eq('branch_id', branch_id);
    const read = () => (includeInactive ? base() : base().eq('is_active', true)).order('sort_order', { ascending: true }).order('name', { ascending: true });
    const first = await read();
    if (first.error) return { data: null, error: explain(first.error, 'Unable to load the categories.') };
    let rows = first.data ?? [];
    if (rows.length === 0) {
      const { count, error: countError } = await supabase
        .from('kitchen_categories')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenant_id)
        .eq('branch_id', branch_id);
      if (countError) return { data: null, error: explain(countError, 'Unable to load the categories.') };
      if ((count ?? 0) === 0) {
        const seed = DEFAULT_KITCHEN_CATEGORIES.map((name, i) => ({ tenant_id, branch_id, name, sort_order: (i + 1) * 10 }));
        const { error: seedError } = await supabase.from('kitchen_categories').insert(seed);
        // Another device may have written the same list a moment earlier; either way, read what is there.
        // A login that may not add categories leaves the list empty for someone who may.
        if (seedError && seedError.code === '42501') return { data: [], error: null };
        if (seedError && seedError.code !== '23505') return { data: null, error: explain(seedError, 'Unable to set up the categories.') };
        const again = await read();
        if (again.error) return { data: null, error: explain(again.error, 'Unable to load the categories.') };
        rows = again.data ?? [];
      }
    }
    return { data: rows.filter(isRecord).map(mapCategory), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to load the categories.') };
  }
}

/** Adds a category, or renames one when an id is given. Old entries keep the name they were saved with. */
export async function saveKitchenCategory(name: string, id?: string): Promise<ServiceResult<KitchenCategory>> {
  try {
    const { tenant_id, branch_id } = scope();
    const trimmed = name.trim();
    if (!trimmed) return { data: null, error: 'Give the category a name.' };
    if (trimmed.length > 40) return { data: null, error: 'Keep the category name to 40 letters.' };
    const query = id
      ? supabase.from('kitchen_categories').update({ name: trimmed, is_active: true }).eq('id', id).eq('tenant_id', tenant_id).eq('branch_id', branch_id)
      : supabase.from('kitchen_categories').insert({ tenant_id, branch_id, name: trimmed, sort_order: 100 });
    const { data, error } = await query.select(CATEGORY_COLUMNS).single();
    if (error || !isRecord(data)) return { data: null, error: explain(error, 'Unable to save the category.') };
    return { data: mapCategory(data), error: null };
  } catch (err) {
    return { data: null, error: explain(err, 'Unable to save the category.') };
  }
}

/** Hides a category from the picker, or brings it back. Entries under it are untouched. */
export async function setKitchenCategoryActive(id: string, isActive: boolean): Promise<ServiceResult<boolean>> {
  try {
    const { tenant_id, branch_id } = scope();
    const { error } = await supabase.from('kitchen_categories').update({ is_active: isActive }).eq('id', id).eq('tenant_id', tenant_id).eq('branch_id', branch_id);
    if (error) return { data: false, error: explain(error, 'Unable to change the category.') };
    return { data: true, error: null };
  } catch (err) {
    return { data: false, error: explain(err, 'Unable to change the category.') };
  }
}
