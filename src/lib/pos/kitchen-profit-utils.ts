/**
 * Task 357: the closing profit of a month in the owner's own layout. Sales, then opening and
 * closing stock, then the costs row by row, the net profit, MG (management) and what is left to
 * share. Food cost is what the kitchen had (opening stock), bought, and spent on food, less what it
 * still has (closing stock). Every spending category is filed under one row by its name; whatever
 * has no row of its own lands in Other exp. Pure: amounts are rupees, worked in paise.
 */
import type { KitchenEntry, KitchenPartyKind } from '@/lib/pos/kitchen-types';
import { formatMoney } from '@/lib/pos/kitchen-utils';

const paise = (amount: number): number => Math.round(amount * 100);

/** The cost rows, in the order of the owner's sheet. */
export const COST_ROWS = [
  { key: 'food', label: 'Food cost' },
  { key: 'fuel', label: 'Fuel cost' },
  { key: 'eb', label: 'EB' },
  { key: 'asset', label: 'Asset & maintenance' },
  { key: 'bank', label: 'Bank charges and commission' },
  { key: 'govt', label: 'Govt charges and other' },
  { key: 'packing', label: 'Packing material' },
  { key: 'branding', label: 'Branding and promotion' },
  { key: 'cleaning', label: 'Cleaning material' },
  { key: 'printing', label: 'Printing' },
  { key: 'rent', label: 'Rent' },
  { key: 'salary', label: 'Salary' },
  { key: 'staff', label: 'Staff food' },
  { key: 'other', label: 'Other exp' },
] as const;
export type CostKey = (typeof COST_ROWS)[number]['key'];

/** Checked in this order, so "Staff food" is not taken for food and "Bank charges" not for a charge. */
const MATCHERS: readonly (readonly [CostKey, RegExp])[] = [
  ['staff', /\bstaff\s*(food|meal|tea|snack)/i],
  ['bank', /\b(bank|commission|gateway|upi\s*charge|card\s*charge)/i],
  ['govt', /\b(govt|gov|government|licen[cs]e|gst|fssai|permit|municipal|corporation)|\btax(es)?\b/i],
  ['food', /\bfood|\bingredient|\braw\s*material/i],
  ['fuel', /\b(fuel|gas|lpg|diesel|petrol|cng)\b/i],
  ['eb', /\b(eb|electricity|electric|current\s*bill|power)\b/i],
  ['asset', /\b(asset|maintenance|maintainance|repair|equipment|machine)/i],
  ['packing', /\b(packing|packaging|packing\s*material)/i],
  ['branding', /\b(brand|promotion|advert|marketing|banner)/i],
  ['cleaning', /\b(clean|housekeeping|detergent|sanitiz)/i],
  ['printing', /\bprint/i],
  ['rent', /\brent\b/i],
  ['salary', /\b(salary|salaries|wage|payroll)/i],
];

/** The row a spending category is filed under. */
export function costRowFor(category: string | null | undefined): CostKey {
  const name = (category ?? '').trim();
  if (!name) return 'other';
  for (const [key, pattern] of MATCHERS) if (pattern.test(name)) return key;
  return 'other';
}

export type ProfitInput = {
  /** Sent, bought, spent and carried entries of the dates. */
  entries: readonly KitchenEntry[];
  partyKind: ReadonlyMap<string, KitchenPartyKind>;
  openingStock: number;
  closingStock: number;
  days: number;
  /** MG: what goes to management out of the net profit. */
  mg: number;
};

export type ProfitLine =
  | { kind: 'blank'; key: string }
  | { kind: 'figure' | 'cost' | 'total'; key: string; label: string; amount: number; /** What it is made of. */ includes: string | null };

export type ProfitStatement = {
  lines: ProfitLine[];
  sales: number;
  netProfit: number;
  shareable: number;
  /** Spent entries with no category, counted under Other exp. */
  unfiled: number;
};

const money = (p: number): string => formatMoney(p / 100);

export function buildProfit(input: ProfitInput): ProfitStatement {
  let sales = 0;
  let carriedSales = 0;
  let bought = 0;
  const spent: Record<CostKey, number> = Object.fromEntries(COST_ROWS.map((r) => [r.key, 0])) as Record<CostKey, number>;
  /** Category name → paise, per row, for the "Includes" line. */
  const parts: Record<CostKey, Map<string, number>> = Object.fromEntries(COST_ROWS.map((r) => [r.key, new Map<string, number>()])) as Record<CostKey, Map<string, number>>;
  const shared = new Map<string, number>();
  for (const e of input.entries) if (e.voided_at === null && e.share_of) shared.set(e.share_of, (shared.get(e.share_of) ?? 0) + paise(e.amount));
  let unfiled = 0;

  for (const e of input.entries) {
    if (e.voided_at !== null) continue;
    const kind = e.party_id ? input.partyKind.get(e.party_id) : undefined;
    if (e.type === 'sent') sales += paise(e.amount);
    else if (e.type === 'carried' && !e.share_of && kind === 'branch') { sales += paise(e.amount); carriedSales += paise(e.amount); }
    else if (e.type === 'bought' || (e.type === 'carried' && !e.share_of && kind === 'vendor')) bought += paise(e.amount);
    else if (e.type === 'spent') {
      const cost = paise(e.amount) - (shared.get(e.id) ?? 0);
      const name = e.category?.trim() || null;
      if (!name) unfiled += 1;
      const row = costRowFor(name);
      spent[row] += cost;
      parts[row].set(name ?? 'No category', (parts[row].get(name ?? 'No category') ?? 0) + cost);
    }
  }

  const opening = paise(input.openingStock);
  const closing = paise(input.closingStock);
  const cost: Record<CostKey, number> = { ...spent, food: opening + bought + spent.food - closing };
  const includes = (key: CostKey): string | null => {
    const list = [...parts[key]].filter(([, p]) => p !== 0).sort((a, b) => b[1] - a[1]).map(([name, p]) => `${name} ${money(p)}`);
    if (key === 'food') list.unshift(`Opening ${money(opening)}`, `Bought ${money(bought)}`, `Closing −${money(closing)}`);
    return list.length === 0 ? null : list.join(' · ');
  };

  const expenses = COST_ROWS.reduce((sum, r) => sum + cost[r.key], 0);
  const net = sales - expenses;
  const mg = paise(input.mg);
  const days = Math.max(1, Math.floor(input.days));
  const lines: ProfitLine[] = [
    { kind: 'total', key: 'sales', label: 'Total sales', amount: sales / 100, includes: carriedSales > 0 ? `Includes ${money(carriedSales)} brought forward` : null },
    { kind: 'figure', key: 'average', label: 'Average', amount: Math.round(sales / days) / 100, includes: `A day, over ${days} ${days === 1 ? 'day' : 'days'}` },
    { kind: 'blank', key: 'b1' },
    { kind: 'figure', key: 'opening', label: 'Opening stock', amount: opening / 100, includes: null },
    { kind: 'figure', key: 'closing', label: 'Closing stock', amount: closing / 100, includes: null },
    { kind: 'blank', key: 'b2' },
    ...COST_ROWS.map((r): ProfitLine => ({ kind: 'cost', key: r.key, label: r.label, amount: cost[r.key] / 100, includes: includes(r.key) })),
    { kind: 'blank', key: 'b3' },
    { kind: 'total', key: 'net', label: 'Net profit', amount: net / 100, includes: null },
    { kind: 'blank', key: 'b4' },
    { kind: 'figure', key: 'mg', label: 'MG', amount: mg / 100, includes: null },
    { kind: 'blank', key: 'b5' },
    { kind: 'total', key: 'shareable', label: 'Shareable profit', amount: (net - mg) / 100, includes: null },
  ];
  return { lines, sales: sales / 100, netProfit: net / 100, shareable: (net - mg) / 100, unfiled };
}

/** The sheet's rows: the heading, then label, amount and what it is made of. */
export function profitSheetRows(title: string, statement: ProfitStatement): (string | number | null)[][] {
  return [
    [title.toUpperCase(), null, null],
    [null, null, null],
    ...statement.lines.map((l): (string | number | null)[] => (l.kind === 'blank' ? [null, null, null] : [l.label.toUpperCase(), l.amount, l.includes])),
  ];
}
