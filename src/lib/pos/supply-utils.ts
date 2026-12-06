/** Task 346: what a supply request is, how it reads, and what is typed into a new one. Pure. */
import { formatQty } from '@/lib/pos/kitchen-utils';
import { parseDelivery, type Delivery } from '@/lib/pos/delivery-utils';

export type SupplyStatus = 'waiting' | 'sent' | 'declined' | 'cancelled';
export type SupplyItem = { id: string; name: string; unit: string };
export type SupplyLine = { itemId: string; name: string; unit: string; qty: number };
export type SupplyRequest = {
  id: string;
  outletId: string;
  outletName: string;
  status: SupplyStatus;
  note: string | null;
  requestedBy: string;
  createdAt: string;
  closedBy: string | null;
  closedAt: string | null;
  lines: SupplyLine[];
  /** Task 351: what went for it, and what arrived once checked. */
  delivery?: Delivery | null;
};
export type SupplyList = { waiting: SupplyRequest[]; closed: SupplyRequest[] };

/** What the Send slip starts with when it answers a request (task 350). */
export type SendFromRequest = {
  /** The kitchen's branch of the same name as the one asking, or null for the kitchen to choose. */
  partyId: string | null;
  lines: Record<string, { qty: number; price: number | null }>;
  order: string[];
  asked: Record<string, number>;
  /** Names asked for that the kitchen no longer has as items. */
  missing: string[];
};

const sameName = (name: string): string => name.trim().toLowerCase();

/** Quantities as asked (owner's choice), each at the item's set price. */
export function sendFromRequest(
  request: Pick<SupplyRequest, 'outletName' | 'lines'>,
  items: ReadonlyMap<string, { sell_price: number | null; is_active: boolean }>,
  parties: readonly { id: string; kind: string; name: string; is_active: boolean }[],
): SendFromRequest {
  const matches = parties.filter((p) => p.kind === 'branch' && p.is_active && sameName(p.name) === sameName(request.outletName));
  const from: SendFromRequest = { partyId: matches.length === 1 ? matches[0]?.id ?? null : null, lines: {}, order: [], asked: {}, missing: [] };
  for (const line of request.lines) {
    const item = items.get(line.itemId);
    if (!item || !item.is_active) { from.missing.push(line.name); continue; }
    from.lines[line.itemId] = { qty: line.qty, price: item.sell_price };
    from.asked[line.itemId] = line.qty;
    from.order.push(line.itemId);
  }
  return from;
}

type StockOf = ReadonlyMap<string, { stock: number; unit: string }>;

/** Whether the kitchen has less of any asked item than was asked. */
export const anyShort = (asked: Readonly<Record<string, number>>, items: StockOf): boolean =>
  Object.entries(asked).some(([id, qty]) => { const item = items.get(id); return item !== undefined && item.stock < qty; });

/**
 * Task 356: the slip's lines from the request at the kitchen's stock (fit) or as asked (not fit).
 * No more than the shelf holds, nothing when it is empty, whole pieces for pieces; lines the kitchen
 * added itself, or took off, are left alone.
 */
export function fitToStock<L extends { qty: number }>(lines: Readonly<Record<string, L>>, asked: Readonly<Record<string, number>>, items: StockOf, fit: boolean): Record<string, L> {
  const next: Record<string, L> = { ...lines };
  for (const [id, wanted] of Object.entries(asked)) {
    const line = lines[id];
    const item = items.get(id);
    if (!line || !item) continue;
    const held = Math.max(0, Math.min(wanted, item.stock));
    next[id] = { ...line, qty: !fit ? wanted : item.unit === 'pcs' ? Math.floor(held) : Math.round(held * 1000) / 1000 };
  }
  return next;
}

export const SUPPLY_STATUS_LABELS: Readonly<Record<SupplyStatus, string>> = { waiting: 'Waiting', sent: 'Sent', declined: 'Declined', cancelled: 'Cancelled' };

const object = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw Error('Invalid supply data');
  return v as Record<string, unknown>;
};
const list = (v: unknown): unknown[] => { if (!Array.isArray(v)) throw Error('Invalid supply data'); return v; };
const text = (v: unknown): string => { if (typeof v !== 'string') throw Error('Invalid supply data'); return v; };
const optional = (v: unknown): string | null => (v === null || v === undefined ? null : text(v));
const quantity = (v: unknown): number => { const n = Number(v); if (!Number.isFinite(n) || n <= 0) throw Error('Invalid supply quantity'); return n; };

export const parseSupplyItems = (v: unknown): SupplyItem[] =>
  list(v).map((row) => { const r = object(row); return { id: text(r.id), name: text(r.name), unit: text(r.unit) }; });

export function parseSupplyRequest(v: unknown): SupplyRequest {
  const r = object(v);
  const status = text(r.status);
  if (!(status in SUPPLY_STATUS_LABELS)) throw Error('Invalid supply status');
  return {
    id: text(r.id), outletId: text(r.outlet_id), outletName: optional(r.outlet_name) ?? 'Branch', status: status as SupplyStatus,
    note: optional(r.note), requestedBy: text(r.requested_by), createdAt: text(r.created_at), closedBy: optional(r.closed_by), closedAt: optional(r.closed_at),
    lines: list(r.lines).map((row) => { const l = object(row); return { itemId: text(l.item_id), name: text(l.name), unit: text(l.unit), qty: quantity(l.qty) }; }),
    delivery: r.delivery === null || r.delivery === undefined ? null : parseDelivery(r.delivery),
  };
}

export function parseSupplyList(v: unknown): SupplyList {
  const r = object(v);
  return { waiting: list(r.waiting).map(parseSupplyRequest), closed: list(r.closed).map(parseSupplyRequest) };
}

/** "Fresh cream 5 kg, Sugar 10 kg" */
export const supplySummary = (request: Pick<SupplyRequest, 'lines'>): string =>
  request.lines.map((l) => `${l.name} ${formatQty(l.qty, l.unit).trim()}`).join(', ');

export const supplyCount = (n: number): string => (n === 1 ? '1 item' : `${n} items`);

/** When it was asked, India time: "4 Dec, 1:30 am". */
export function supplyTime(iso: string): string {
  const date = new Date(iso);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })
    : '';
}

/** What a quantity box may hold: digits and one point, at most three places. */
export const typedQuantity = (value: string): string => {
  const [whole = '', ...rest] = value.replace(',', '.').replace(/[^0-9.]/g, '').split('.');
  return rest.length === 0 ? whole.slice(0, 6) : `${whole.slice(0, 6)}.${rest.join('').slice(0, 3)}`;
};

/** The lines worth sending: every box with a quantity above nothing. Empty boxes are left out. */
export const supplyLines = (typed: Readonly<Record<string, string>>): { itemId: string; qty: number }[] =>
  Object.entries(typed)
    .map(([itemId, value]) => ({ itemId, qty: Number(value) }))
    .filter((l) => Number.isFinite(l.qty) && l.qty > 0);
