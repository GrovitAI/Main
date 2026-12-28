/**
 * The Central Kitchen's books: items it makes and buys, the branches it sends
 * to and the vendors it buys from, and one entry per thing that happened.
 * Amounts here are rupees; the database keeps paise.
 */
import type { ServiceResult } from './finance-types';

export type { ServiceResult };

export type KitchenUnit = 'kg' | 'L' | 'pcs';
export const KITCHEN_UNITS: readonly KitchenUnit[] = ['kg', 'L', 'pcs'];
export type KitchenItemKind = 'raw_material' | 'finished_good';

export type KitchenPartyKind = 'branch' | 'vendor';
export type KitchenMode = 'cash' | 'upi' | 'bank';
/**
 * 'issued' (task 242): raw materials given to the kitchen from the store, which counts as used.
 * 'carried' (task 313): Pending from earlier, an amount a branch owed or the kitchen owed a vendor as of a date.
 */
export type KitchenEntryType = 'sent' | 'received' | 'bought' | 'paid' | 'spent' | 'made' | 'count' | 'issued' | 'carried';

export type KitchenItem = {
  id: string;
  item_kind: KitchenItemKind;
  name: string;
  unit: KitchenUnit;
  /** What a branch pays per unit; null for a raw material the kitchen only buys. */
  sell_price: number | null;
  /** What one unit costs the kitchen to make (finished goods), the rate without packing; null when not set. */
  cost_price: number | null;
  /** Task 295: packing for one unit (finished goods), added to the rate for the cost; null when none. */
  packing_price: number | null;
  /** Task 295: its category: a spending one for a raw material, a finished goods one for a finished good. */
  category_id: string | null;
  stock: number;
  is_active: boolean;
  updated_at: string;
};

export type KitchenItemInput = {
  name: string;
  /** Omitted on an edit: preserve the classification. */
  item_kind?: KitchenItemKind;
  unit: KitchenUnit;
  sell_price: number | null;
  /** Left out: unchanged. */
  cost_price?: number | null;
  /** Task 295: left out, unchanged. */
  packing_price?: number | null;
  /** Task 295: left out, unchanged. */
  category_id?: string | null;
  /** Only read when the item is created. */
  opening_stock?: number;
};

/** Task 295: one item a vendor usually supplies. */
export type KitchenVendorItem = { party_id: string; item_id: string };

export type KitchenParty = {
  id: string;
  purchase_category_id?: string | null;
  kind: KitchenPartyKind;
  name: string;
  phone: string | null;
  is_active: boolean;
  /** What stood between us when the app started, rupees; positive is owed to the kitchen (branch) or by it (vendor). */
  opening: number;
};

export type KitchenPartyInput = {
  kind: KitchenPartyKind;
  purchase_category_id?: string | null;
  name: string;
  phone?: string | null;
  /** Left out: unchanged. */
  opening?: number;
};

/** An expense category: the kitchen's own list, seeded with the usual ones. */
export type KitchenCategory = {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
  /** Task 279: set on a sub-category, the category it sits in (one level only). */
  parent_id?: string | null;
  /** Task 279: what an entry under it must name: the route (Transport) or the person (Salary advance). */
  asks?: KitchenCategoryAsks | null;
  /** Task 295: 'goods' for a finished goods category; spending categories leave it out. */
  scope?: 'spend' | 'goods';
};

export type KitchenCategoryAsks = 'route' | 'person';

/** Task 279: what a Spent entry was for (Milk), kept with its category so it brings it next time. */
export type KitchenParticular = {
  id: string;
  name: string;
  /** The category or sub-category it is filed under. */
  category_id: string;
  is_active: boolean;
};

export type KitchenRouteDir = 'from' | 'to';

export type KitchenEntryLine = {
  id: string;
  item_id: string;
  qty: number;
  price: number;
  line_total: number;
};

export type KitchenEntry = {
  id: string;
  purchase_category_id?: string | null;
  purchase_category_name?: string | null;
  type: KitchenEntryType;
  entry_date: string;
  party_id: string | null;
  item_id: string | null;
  qty: number | null;
  from_qty: number | null;
  amount: number;
  /** A buy or an expense paid on the spot (false: pay later, task 313). False for Pending from earlier; true for every other type. */
  paid: boolean;
  mode: KitchenMode | null;
  category: string | null;
  note: string | null;
  /** Task 378: the person's own note on a Spent entry (its note column holds the particular). */
  memo?: string | null;
  created_by: string;
  /** The login that made it (set by the database since task 202; older entries have none). */
  created_by_id?: string | null;
  created_at: string;
  voided_at: string | null;
  /** Stored staff-name snapshot; older cached entries may not include it. */
  voided_by?: string | null;
  void_reason: string | null;
  /** Set on a corrected entry: the one it took the place of, now voided "Edited". */
  replaces_id: string | null;
  /** Task 279, Spent: the particular, the category or sub-category picked, its sub-category's name, the quantity's unit, the route and the person. */
  particular_id?: string | null;
  category_id?: string | null;
  subcategory?: string | null;
  qty_unit?: KitchenUnit | null;
  route_party_id?: string | null;
  route_dir?: KitchenRouteDir | null;
  roster_id?: string | null;
  /** Task 352: set on a branch's share of an expense: the expense it belongs to. */
  share_of?: string | null;
  lines: KitchenEntryLine[];
};

/** What a payment is set against: one row per buy or send it covers. */
export type KitchenAllocation = {
  payment_id: string;
  covers_id: string;
  amount: number;
};

export type KitchenPartyBalance = {
  party_id: string;
  kind: KitchenPartyKind;
  name: string;
  phone: string | null;
  is_active: boolean;
  /** Positive: a branch still owes the kitchen, or the kitchen still owes a vendor. Includes the opening balance. */
  balance: number;
  opening: number;
  last_entry_date: string | null;
};

/** A pay-later buy or expense, a send, or Pending from earlier (task 313) that money can still be matched against. */
export type KitchenOpenDocument = {
  entry_id: string;
  party_id: string;
  type: 'bought' | 'sent' | 'spent' | 'carried';
  entry_date: string;
  amount: number;
  covered: number;
  open: number;
  /** While a payment is being edited: what that payment already set against this one, counted as open again. */
  reopened: number;
};

export type PostLineInput = { item_id: string; qty: number; price: number };
export type CoverInput = { entry_id: string; amount: number };

export type PostEntryInput =
  | { type: 'sent'; party_id: string; entry_date?: string; lines: PostLineInput[]; note?: string | null }
  | { type: 'bought'; party_id: string; entry_date?: string; lines: PostLineInput[]; paid: boolean; mode?: KitchenMode | null; note?: string | null; purchase_category_id?: string | null }
  | { type: 'received' | 'paid'; party_id: string; entry_date?: string; amount: number; mode: KitchenMode; note?: string | null; covers?: CoverInput[] }
  /** Task 313: paid false is Pay later, with the vendor in party_id and no mode. */
  /** Task 352: `shares` is what branches owe towards it. */
  | { type: 'spent'; entry_date?: string; amount: number; mode: KitchenMode | null; category: string; note?: string | null; memo?: string | null; spend?: SpendDetails; paid?: boolean; party_id?: string | null; shares?: { party_id: string; amount: number }[] }
  /** Task 313: Pending from earlier: what a branch or vendor stood at as of a date. */
  | { type: 'carried'; party_id: string; entry_date: string; amount: number; note?: string | null }
  | { type: 'made' | 'count'; item_id: string; entry_date?: string; qty: number; note?: string | null }
  | { type: 'issued'; entry_date?: string; lines: { item_id: string; qty: number }[]; note?: string | null };

/**
 * Task 279: a Spent entry by particular. The database files it under the category (and keeps a new
 * particular for next time); the route or person is required where the category asks for it.
 */
export type SpendDetails = {
  particular_id: string | null;
  particular_name: string;
  category_id: string;
  qty: number | null;
  qty_unit: KitchenUnit | null;
  route_party_id: string | null;
  route_dir: KitchenRouteDir | null;
  roster_id: string | null;
};

export type KitchenEntryFilter = {
  /** Inclusive, 'YYYY-MM-DD'. */
  from?: string;
  to?: string;
  /** Only days before this one. */
  before?: string;
  party_id?: string;
  item_id?: string;
  types?: KitchenEntryType[];
  includeVoided?: boolean;
  limit?: number;
};
