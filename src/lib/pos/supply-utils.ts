/** Task 346: what a supply request is, how it reads, and what is typed into a new one. Pure. */
import { formatQty } from '@/lib/pos/kitchen-utils';
import { parseDelivery, type CardLine, type Delivery } from '@/lib/pos/delivery-utils';

export type SupplyStatus = 'waiting' | 'sent' | 'declined' | 'cancelled';
export type SupplyItem = { id: string; name: string; unit: string };
export type SupplyLine = { itemId: string; name: string; unit: string; qty: number };
export type SupplyRequest = {
  id: string;
  /** Task 372: the number it is known by, #1, #2, ...; null only for data from before numbering. */
  requestNo: number | null;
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
  /** When the branch last changed it; sent back when answering, so a stale slip is refused. */
  updatedAt?: string | null;
  /** Task 359: the kitchen has taken it on; the branch can no longer change it. */
  acceptedAt?: string | null;
  acceptedBy?: string | null;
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

/** Accepted and not yet sent. */
export const isPreparing = (request: Pick<SupplyRequest, 'status' | 'acceptedAt'>): boolean =>
  request.status === 'waiting' && Boolean(request.acceptedAt);

/** When the branch changed a request the kitchen has not yet taken on, or null. */
export function changedSinceAsked(request: Pick<SupplyRequest, 'status' | 'createdAt' | 'updatedAt' | 'acceptedAt'>): string | null {
  if (request.status !== 'waiting' || request.acceptedAt || !request.updatedAt) return null;
  return Date.parse(request.updatedAt) > Date.parse(request.createdAt) ? request.updatedAt : null;
}

export type RequestChange = { itemId: string; name: string; unit: string; before: number | null; now: number | null };

/** Task 359: what the branch changed between the request the slip was filled from and the one that stands. */
export function requestChanges(before: Pick<SupplyRequest, 'lines'>, now: Pick<SupplyRequest, 'lines'>): RequestChange[] {
  const was = new Map(before.lines.map((l) => [l.itemId, l]));
  const is = new Map(now.lines.map((l) => [l.itemId, l]));
  return [...new Map([...was, ...is]).values()]
    .map((l) => ({ itemId: l.itemId, name: l.name, unit: l.unit, before: was.get(l.itemId)?.qty ?? null, now: is.get(l.itemId)?.qty ?? null }))
    .filter((c) => c.before !== c.now)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The slip brought up to the changed request. Only what the branch changed moves: a quantity the
 * kitchen typed over for an unchanged item, its rates, and items it added itself are left alone.
 */
export function applyRequestChange<L extends { qty: number; price: number | null }>(
  lines: Readonly<Record<string, L>>, order: readonly string[], asked: Readonly<Record<string, number>>, from: SendFromRequest,
): { lines: Record<string, L | { qty: number; price: number | null }>; order: string[] } {
  const next: Record<string, L | { qty: number; price: number | null }> = { ...lines };
  const nextOrder = [...order];
  for (const id of Object.keys(asked)) if (!(id in from.asked)) delete next[id];
  for (const id of from.order) {
    const wanted = from.asked[id];
    const start = from.lines[id];
    if (wanted === undefined || !start || asked[id] === wanted) continue;
    const line = lines[id];
    next[id] = line ? { ...line, qty: wanted } : start;
    if (!nextOrder.includes(id)) nextOrder.push(id);
  }
  return { lines: next, order: nextOrder.filter((id) => id in next) };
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

const requestNumber = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== undefined && Number.isInteger(n) && n > 0 ? n : null; };

export function parseSupplyRequest(v: unknown): SupplyRequest {
  const r = object(v);
  const status = text(r.status);
  if (!(status in SUPPLY_STATUS_LABELS)) throw Error('Invalid supply status');
  return {
    id: text(r.id), requestNo: requestNumber(r.request_no), outletId: text(r.outlet_id), outletName: optional(r.outlet_name) ?? 'Branch', status: status as SupplyStatus,
    note: optional(r.note), requestedBy: text(r.requested_by), createdAt: text(r.created_at), closedBy: optional(r.closed_by), closedAt: optional(r.closed_at),
    lines: list(r.lines).map((row) => { const l = object(row); return { itemId: text(l.item_id), name: text(l.name), unit: text(l.unit), qty: quantity(l.qty) }; }),
    delivery: r.delivery === null || r.delivery === undefined ? null : parseDelivery(r.delivery),
    updatedAt: optional(r.updated_at), acceptedAt: optional(r.accepted_at), acceptedBy: optional(r.accepted_by),
  };
}

export function parseSupplyList(v: unknown): SupplyList {
  const r = object(v);
  return { waiting: list(r.waiting).map(parseSupplyRequest), closed: list(r.closed).map(parseSupplyRequest) };
}

/** "Fresh cream 5 kg, Sugar 10 kg" */
export const supplySummary = (request: Pick<SupplyRequest, 'lines'>): string =>
  request.lines.map((l) => `${l.name} ${formatQty(l.qty, l.unit).trim()}`).join(', ');

/** What was asked, item against quantity, for a list card. */
export const requestLines = (request: Pick<SupplyRequest, 'lines'>): CardLine[] =>
  request.lines.map((l) => ({ name: l.name, value: formatQty(l.qty, l.unit).trim() }));

export const supplyCount =(n: number): string => (n === 1 ? '1 item' : `${n} items`);

/** When it was asked, India time: "4 Dec, 1:30 am". */
export function supplyTime(iso: string): string {
  const date = new Date(iso);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })
    : '';
}

/** Why a delivery to check is not the one first sent, or null. */
export function changedNote(delivery: Pick<Delivery, 'status' | 'changedAt' | 'recheck'>): string | null {
  if (delivery.status !== 'unchecked') return null;
  if (delivery.recheck) return 'Changed after you checked';
  return delivery.changedAt ? `Changed by kitchen ${supplyTime(delivery.changedAt)}` : null;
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

/** Task 371: the lines of a request about to be sent, as the review lists them: the kitchen's items in their order, each with what was typed. */
export function reviewLines(items: readonly SupplyItem[], lines: readonly { itemId: string; qty: number }[]): CardLine[] {
  const typed = new Map(lines.map((l) => [l.itemId, l.qty]));
  return items.flatMap((item) => {
    const qty = typed.get(item.id);
    return qty === undefined ? [] : [{ name: item.name, value: formatQty(qty, item.unit) }];
  });
}

/** "#24", or nothing for a request with no number. */
export const requestRef = (request: Pick<SupplyRequest, 'requestNo'> | null | undefined): string => (request?.requestNo ? `#${request.requestNo}` : '');

/** The request a delivery was sent for, by the send it is: the delivery of that request is its latest send. */
export const requestOfDelivery = <R extends Pick<SupplyRequest, 'delivery'>>(requests: readonly R[], entryId: string): R | undefined =>
  requests.find((r) => r.delivery?.entryId === entryId);
