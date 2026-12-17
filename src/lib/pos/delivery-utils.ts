/** Task 351: what a delivery is, how it reads, and what a branch types when checking it. Pure. */
import { formatMoney, formatQty } from '@/lib/pos/kitchen-utils';

export type DeliveryStatus = 'unchecked' | 'matched' | 'waiting' | 'accepted' | 'rejected';
export type DeliveryLine = { itemId: string; name: string; unit: string; asked: number | null; sent: number | null; received: number | null };
export type Delivery = {
  entryId: string;
  checkId: string | null;
  outletName: string;
  sentAt: string;
  fromRequest: boolean;
  status: DeliveryStatus;
  reason: string | null;
  checkedBy: string | null;
  checkedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  /** What accepting changes in the amount owed, in rupees; only for logins that see amounts. */
  change: number | null;
  lines: DeliveryLine[];
  /** Task 359: when the kitchen last corrected it, until the branch has checked it again. */
  changedAt?: string | null;
  /** The correction dropped a check the branch had already made. */
  recheck?: boolean;
};

/** The branch's words and the kitchen's differ: the same difference "is with" one and "to approve" for the other. */
export const DELIVERY_LABELS: Readonly<Record<DeliveryStatus, string>> = {
  unchecked: 'To check', matched: 'Received', waiting: 'With kitchen', accepted: 'Accepted', rejected: 'Kept as sent',
};

const object = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw Error('Invalid delivery data');
  return v as Record<string, unknown>;
};
const text = (v: unknown): string => { if (typeof v !== 'string') throw Error('Invalid delivery data'); return v; };
const optional = (v: unknown): string | null => (v === null || v === undefined ? null : text(v));
const amount = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw Error('Invalid delivery quantity');
  return n;
};

export function parseDelivery(v: unknown): Delivery {
  const r = object(v);
  const status = text(r.status);
  if (!(status in DELIVERY_LABELS)) throw Error('Invalid delivery status');
  if (!Array.isArray(r.lines)) throw Error('Invalid delivery data');
  const paise = amount(r.change_paise);
  return {
    entryId: text(r.entry_id), checkId: optional(r.check_id), outletName: optional(r.outlet_name) ?? 'Branch', sentAt: text(r.sent_at),
    fromRequest: r.from_request === true, status: status as DeliveryStatus, reason: optional(r.reason),
    checkedBy: optional(r.checked_by), checkedAt: optional(r.checked_at), decidedBy: optional(r.decided_by), decidedAt: optional(r.decided_at),
    change: paise === null ? null : paise / 100,
    changedAt: optional(r.changed_at), recheck: r.recheck === true,
    lines: r.lines.map((row) => { const l = object(row); return { itemId: text(l.item_id), name: text(l.name), unit: text(l.unit), asked: amount(l.asked), sent: amount(l.sent), received: amount(l.received) }; }),
  };
}

export const parseDeliveries = (v: unknown): Delivery[] => {
  if (!Array.isArray(v)) throw Error('Invalid delivery data');
  return v.map(parseDelivery);
};

/** The items that actually went; an item only asked for is not something to receive. */
export const sentLines = (delivery: Pick<Delivery, 'lines'>): (DeliveryLine & { sent: number })[] =>
  delivery.lines.filter((l): l is DeliveryLine & { sent: number } => l.sent !== null);

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/** "2 kg short", "1 kg extra", or null when it arrived as sent. */
export function differenceText(sent: number, received: number, unit: string): string | null {
  const gap = round3(received - sent);
  if (gap === 0) return null;
  return `${formatQty(Math.abs(gap), unit).trim()} ${gap < 0 ? 'short' : 'extra'}`;
}

/** The boxes start with what was sent (the kitchen's slip does the same with what was asked). */
export const startReceived = (delivery: Delivery): Record<string, string> =>
  Object.fromEntries(sentLines(delivery).map((l) => [l.itemId, String(l.received ?? l.sent)]));

/** What the boxes say: whether every one is filled, and whether anything differs from what was sent. */
export function readReceived(delivery: Delivery, typed: Readonly<Record<string, string>>): {
  lines: { itemId: string; received: number }[]; blank: string | null; differs: boolean;
} {
  const lines: { itemId: string; received: number }[] = [];
  let blank: string | null = null;
  let differs = false;
  for (const line of sentLines(delivery)) {
    const value = typed[line.itemId] ?? '';
    const received = Number(value);
    if (value.trim() === '' || !Number.isFinite(received) || received < 0) { blank ??= line.name; continue; }
    lines.push({ itemId: line.itemId, received });
    if (round3(received - line.sent) !== 0) differs = true;
  }
  return { lines, blank, differs };
}

/** One line of a list card: the item and its figure ("Kit Kat", "20 pcs"); `warn` marks a difference. */
export type CardLine = { name: string; value: string; warn?: boolean };

/** What went, item against quantity, for a list card. */
export const deliveryLines = (delivery: Pick<Delivery, 'lines'>): CardLine[] =>
  sentLines(delivery).map((l) => ({ name: l.name, value: formatQty(l.sent, l.unit).trim() }));

/** "Fresh cream 5 kg, Sugar 10 kg": what went. */
export const deliverySummary = (delivery: Pick<Delivery, 'lines'>): string =>
  sentLines(delivery).map((l) => `${l.name} ${formatQty(l.sent, l.unit).trim()}`).join(', ');

/** "Owes ₹100 less" for the kitchen's approval, or null when the money does not move. */
export function owesText(change: number | null): string | null {
  if (change === null || change === 0) return null;
  return `Owes ${formatMoney(Math.abs(change))} ${change < 0 ? 'less' : 'more'}`;
}
