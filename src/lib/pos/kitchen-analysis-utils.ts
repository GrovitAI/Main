/**
 * Task 362: Analysis as Income and Expense. One read of the chosen dates' entries, sorted into
 * the two sides here, so every filter answers at once. The totals follow kitchen_range_report:
 * sales are sends plus what a branch owed from before; expense is purchases plus other expenses,
 * less what branches share of them (task 352). Pure.
 */
import { MONEY_FORMAT, QTY_FORMAT, type SheetCell, type SheetSpec } from '@/lib/pos/xlsx-export';
import { kitchenCsvCell, type KitchenDateRange } from '@/lib/pos/kitchen-analytics-utils';
import { formatQty, matchesSearch } from '@/lib/pos/kitchen-utils';
import type { KitchenEntry, KitchenItem, KitchenMode, KitchenParty } from '@/lib/pos/kitchen-types';

/** Income is what was sold to branches, or the money that came in; the two are never added. */
export type AnalysisSide = 'sales' | 'received' | 'expense';
export type ExpenseGroup = 'bought' | 'spent';
export type PaidBy = KitchenMode | 'later';

export const PAID_BY_LABEL: Record<PaidBy, string> = { cash: 'Cash', upi: 'UPI', bank: 'Bank', later: 'Pay later' };

export type AnalysisPart = { key: string; name: string; qty: number | null; unit: string | null; paise: number };

export type AnalysisEntry = {
  id: string;
  date: string;
  createdAt: string;
  side: AnalysisSide;
  /** Bought or Spent, for an expense; null on the income sides. */
  group: ExpenseGroup | null;
  kind: 'Sent' | 'Received' | 'Bought' | 'Spent' | 'Brought forward';
  partyId: string | null;
  /** The branch or vendor, or the person a salary went to. */
  party: string;
  category: string | null;
  subcategory: string | null;
  paidBy: PaidBy | null;
  note: string;
  /** Branches share this expense; the amount is what the kitchen kept. */
  shared: boolean;
  paise: number;
  parts: AnalysisPart[];
};

export type AnalysisNames = {
  items: ReadonlyMap<string, Pick<KitchenItem, 'name' | 'unit'>>;
  parties: ReadonlyMap<string, Pick<KitchenParty, 'name' | 'kind'>>;
  staff: ReadonlyMap<string, string>;
};

const toPaise = (rupees: number): number => Math.round(rupees * 100);
const textKey = (name: string): string => name.trim().toLowerCase();

export function analysisEntries(entries: readonly KitchenEntry[], { items, parties, staff }: AnalysisNames): AnalysisEntry[] {
  const shared = new Map<string, number>();
  for (const e of entries) if (e.share_of && e.voided_at === null) shared.set(e.share_of, (shared.get(e.share_of) ?? 0) + toPaise(e.amount));

  const out: AnalysisEntry[] = [];
  for (const e of entries) {
    // A branch's share of an expense is not a sale; it only lowers the expense.
    if (e.voided_at !== null || e.share_of) continue;
    const party = e.party_id ? parties.get(e.party_id) : undefined;
    const base = {
      id: e.id, date: e.entry_date, createdAt: e.created_at, partyId: e.party_id, party: party?.name ?? '',
      category: null, subcategory: null, paidBy: null, note: e.note ?? '', shared: false,
    };
    const whole = toPaise(e.amount);
    const single = (name: string, paise: number, qty: number | null = null, unit: string | null = null): AnalysisPart[] =>
      [{ key: textKey(name), name, qty, unit, paise }];
    const lines = (): AnalysisPart[] => e.lines.map((l) => {
      const item = items.get(l.item_id);
      return { key: l.item_id, name: item?.name ?? 'Removed item', qty: l.qty, unit: item?.unit ?? null, paise: toPaise(l.line_total) };
    });

    if (e.type === 'sent') {
      out.push({ ...base, side: 'sales', group: null, kind: 'Sent', paise: whole, parts: e.lines.length ? lines() : single('Goods sent', whole) });
    } else if (e.type === 'carried' && party?.kind === 'branch') {
      out.push({ ...base, side: 'sales', group: null, kind: 'Brought forward', paise: whole, parts: single('Brought forward', whole) });
    } else if (e.type === 'carried' && party?.kind === 'vendor') {
      out.push({ ...base, side: 'expense', group: 'bought', kind: 'Brought forward', category: 'Pending from earlier', paise: whole, parts: single('Brought forward', whole) });
    } else if (e.type === 'received') {
      out.push({ ...base, side: 'received', group: null, kind: 'Received', paidBy: e.mode ?? 'cash', paise: whole, parts: single('Money received', whole) });
    } else if (e.type === 'bought') {
      out.push({
        ...base, side: 'expense', group: 'bought', kind: 'Bought', category: e.purchase_category_name ?? 'Uncategorized',
        paidBy: e.paid ? e.mode ?? 'cash' : 'later', paise: whole, parts: e.lines.length ? lines() : single('Purchase', whole),
      });
    } else if (e.type === 'spent') {
      const category = e.category ?? 'Uncategorized';
      // A particular is kept in the note; without one the category names the expense.
      const name = (e.particular_id ? e.note : null) ?? e.subcategory ?? category;
      const cut = shared.get(e.id) ?? 0;
      const person = e.roster_id ? staff.get(e.roster_id) ?? '' : '';
      out.push({
        ...base, side: 'expense', group: 'spent', kind: 'Spent', category, subcategory: e.subcategory ?? null,
        party: person || base.party, note: e.particular_id ? '' : base.note, shared: cut > 0,
        paidBy: e.paid ? e.mode ?? 'cash' : 'later', paise: whole - cut,
        parts: single(name, whole - cut, e.qty_unit ? e.qty : null, e.qty_unit ?? null),
      });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

export type AnalysisFilter = {
  side: AnalysisSide;
  group: ExpenseGroup | null;
  category: string | null;
  partyId: string | null;
  /** An item's id, or an expense's name in lower case. */
  item: string | null;
  paidBy: PaidBy | null;
  query: string;
};

/** The entries that match, each narrowed to the matching lines so the totals stay true. */
export function filterAnalysis(entries: readonly AnalysisEntry[], f: AnalysisFilter): AnalysisEntry[] {
  const out: AnalysisEntry[] = [];
  for (const e of entries) {
    if (e.side !== f.side) continue;
    if (f.group && e.group !== f.group) continue;
    if (f.category && e.category !== f.category) continue;
    if (f.partyId && e.partyId !== f.partyId) continue;
    if (f.paidBy && e.paidBy !== f.paidBy) continue;
    let parts = f.item ? e.parts.filter((p) => p.key === f.item) : e.parts;
    // A name that matches the vendor or category keeps the whole entry; otherwise only its lines.
    if (f.query.trim() && !matchesSearch(f.query, e.party, e.category, e.subcategory, e.note)) {
      parts = parts.filter((p) => matchesSearch(f.query, p.name, e.party));
    }
    if (parts.length === 0) continue;
    out.push(parts.length === e.parts.length ? e : { ...e, parts, paise: parts.reduce((sum, p) => sum + p.paise, 0) });
  }
  return out;
}

export const analysisTotal = (entries: readonly AnalysisEntry[]): number => entries.reduce((sum, e) => sum + e.paise, 0);

/** The two headline figures: everything sold, and everything bought or spent. */
export function analysisHeadline(entries: readonly AnalysisEntry[]): { sales: number; received: number; bought: number; spent: number } {
  const sum = (match: (e: AnalysisEntry) => boolean): number => analysisTotal(entries.filter(match));
  return {
    sales: sum((e) => e.side === 'sales'),
    received: sum((e) => e.side === 'received'),
    bought: sum((e) => e.group === 'bought'),
    spent: sum((e) => e.group === 'spent'),
  };
}

export type BreakdownBy = 'category' | 'party' | 'item' | 'paidBy';
export type Slice = { key: string; label: string; paise: number; count: number; qty: string };

/** Quantities add up only within a unit: "410 L · 12 kg". */
export function quantityText(parts: readonly AnalysisPart[]): string {
  const byUnit = new Map<string, number>();
  for (const p of parts) if (p.qty !== null && p.unit) byUnit.set(p.unit, (byUnit.get(p.unit) ?? 0) + p.qty);
  return [...byUnit].map(([unit, qty]) => formatQty(qty, unit)).join(' · ');
}

/** The total split by one thing, biggest first. */
export function breakdown(entries: readonly AnalysisEntry[], by: BreakdownBy): Slice[] {
  const slices = new Map<string, { label: string; paise: number; ids: Set<string>; parts: AnalysisPart[] }>();
  const add = (key: string, label: string, paise: number, id: string, parts: readonly AnalysisPart[]): void => {
    const slice = slices.get(key) ?? { label, paise: 0, ids: new Set<string>(), parts: [] };
    slice.paise += paise;
    slice.ids.add(id);
    slice.parts.push(...parts);
    slices.set(key, slice);
  };
  for (const e of entries) {
    if (by === 'item') for (const p of e.parts) add(p.key, p.name, p.paise, e.id, [p]);
    else if (by === 'category') add(e.category ?? '', e.category ?? 'Uncategorized', e.paise, e.id, e.parts);
    else if (by === 'party') add(e.partyId ?? '', e.partyId ? e.party || 'Removed' : 'No vendor', e.paise, e.id, e.parts);
    else add(e.paidBy ?? '', e.paidBy ? PAID_BY_LABEL[e.paidBy] : 'Not recorded', e.paise, e.id, e.parts);
  }
  return [...slices]
    .map(([key, s]) => ({ key, label: s.label, paise: s.paise, count: s.ids.size, qty: by === 'item' ? quantityText(s.parts) : '' }))
    .sort((a, b) => b.paise - a.paise || a.label.localeCompare(b.label));
}

/** What a dropdown can offer: only what these dates actually hold. */
export function analysisOptions(entries: readonly AnalysisEntry[], by: BreakdownBy): { id: string; label: string }[] {
  return breakdown(entries, by).filter((s) => s.key !== '').map((s) => ({ id: s.key, label: s.label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** What an entry was: its items, or the expense's name. */
export function entryTitle(e: AnalysisEntry): string {
  if (e.side === 'received') return e.party || 'Money received';
  const names = e.parts.map((p) => p.name);
  return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
}

export type AnalysisListItem = { type: 'day'; key: string; date: string; paise: number } | { type: 'entry'; key: string; entry: AnalysisEntry };

/** The entries under a heading for each day, with the day's total. */
export function analysisDays(entries: readonly AnalysisEntry[]): AnalysisListItem[] {
  const totals = new Map<string, number>();
  for (const e of entries) totals.set(e.date, (totals.get(e.date) ?? 0) + e.paise);
  const out: AnalysisListItem[] = [];
  let day = '';
  for (const e of entries) {
    if (e.date !== day) {
      day = e.date;
      out.push({ type: 'day', key: 'day:' + day, date: day, paise: totals.get(day) ?? 0 });
    }
    out.push({ type: 'entry', key: e.id, entry: e });
  }
  return out;
}

const HEADING = ['Date', 'Type', 'Branch / vendor / person', 'Category', 'Item', 'Quantity', 'Unit', 'Amount INR', 'Paid by'] as const;

/** One row per line, for the exports; amounts are what is on screen. */
function exportRows(entries: readonly AnalysisEntry[]): SheetCell[][] {
  return entries.flatMap((e) => e.parts.map((p): SheetCell[] => [
    e.date, e.kind, e.party, e.category, p.name, p.qty, p.unit,
    // One line takes the entry's amount, which is exact even if the lines were rounded.
    (e.parts.length === 1 ? e.paise : p.paise) / 100,
    e.paidBy ? PAID_BY_LABEL[e.paidBy] : null,
  ]));
}

export function analysisCsv(entries: readonly AnalysisEntry[], title: string, range: KitchenDateRange): string {
  const rows: (string | number | null)[][] = [
    ['Central Kitchen', title, range.startDate + ' through ' + range.endDate, 'Currency: INR'],
    [...HEADING],
    ...exportRows(entries).map((row) => row.map((cell) => (typeof cell === 'number' || typeof cell === 'string' ? cell : null))),
    [null, 'TOTAL', null, null, null, null, null, analysisTotal(entries) / 100, null],
  ];
  return '﻿' + rows.map((row) => row.map(kitchenCsvCell).join(',')).join('\r\n');
}

export function analysisSheets(entries: readonly AnalysisEntry[], title: string, range: KitchenDateRange): SheetSpec[] {
  return [
    {
      name: 'Report',
      rows: [[...HEADING], ...exportRows(entries), [null, 'TOTAL', null, null, null, null, null, analysisTotal(entries) / 100, null]],
      headerRow: 0, widths: [12, 16, 24, 20, 28, 10, 8, 14, 10], formats: { 5: QTY_FORMAT, 7: MONEY_FORMAT },
    },
    { name: 'Summary', rows: [['Central Kitchen', null], ['Report', title], ['Period', `${range.startDate} to ${range.endDate}`], ['Currency', 'INR']], widths: [26, 60] },
  ];
}
