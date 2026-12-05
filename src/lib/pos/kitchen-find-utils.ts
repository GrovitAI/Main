/**
 * Task 353: find anything in the chosen dates by name. Purchases looks through what was bought
 * (item by item) and what was spent (by particular), so milk shows wherever it was entered;
 * Sales looks through what was sent to branches. Pure.
 */
import { formatQty, matchesSearch } from '@/lib/pos/kitchen-utils';
import type { KitchenEntry, KitchenItem, KitchenParty } from '@/lib/pos/kitchen-types';

export type FindKind = 'sales' | 'purchases';
export type FindHit = {
  key: string;
  date: string;
  name: string;
  /** Where it was entered, and who it was with. */
  detail: string;
  qty: number | null;
  unit: string | null;
  amount: number;
  source: 'Bought' | 'Expense' | 'Sent';
};
export type FindResult = {
  hits: FindHit[];
  amount: number;
  /** "410 L · 12 kg": only what was entered with a quantity. */
  quantities: string;
  /** Hits entered without a quantity, so a total of litres or kilos does not read as complete. */
  withoutQty: number;
};

const paise = (n: number): number => Math.round(n * 100);

type Names = { items: ReadonlyMap<string, Pick<KitchenItem, 'name' | 'unit'>>; parties: ReadonlyMap<string, Pick<KitchenParty, 'name'>> };

export function findEntries(entries: readonly KitchenEntry[], kind: FindKind, query: string, { items, parties }: Names): FindResult {
  const hits: FindHit[] = [];
  // Task 352: an expense split with branches counts only what the kitchen kept.
  const shared = new Map<string, number>();
  for (const e of entries) if (e.share_of && e.voided_at === null) shared.set(e.share_of, (shared.get(e.share_of) ?? 0) + paise(e.amount));

  for (const e of entries) {
    if (e.voided_at !== null) continue;
    const party = e.party_id ? parties.get(e.party_id)?.name ?? '' : '';
    if ((kind === 'sales' && e.type === 'sent') || (kind === 'purchases' && e.type === 'bought')) {
      const source = e.type === 'sent' ? 'Sent' : 'Bought';
      for (const line of e.lines) {
        const item = items.get(line.item_id);
        const name = item?.name ?? 'Removed item';
        if (!matchesSearch(query, name, party)) continue;
        hits.push({ key: `${e.id}:${line.id}`, date: e.entry_date, name, detail: [source, party].filter(Boolean).join(' · '), qty: line.qty, unit: item?.unit ?? null, amount: line.line_total, source });
      }
    } else if (kind === 'purchases' && e.type === 'spent') {
      const name = (e.particular_id ? e.note : null) ?? e.category ?? 'Expense';
      const place = e.subcategory ? `${e.category ?? ''} › ${e.subcategory}` : e.category ?? '';
      if (!matchesSearch(query, name, e.category, e.subcategory, e.note, party)) continue;
      const cut = shared.get(e.id) ?? 0;
      hits.push({
        key: e.id, date: e.entry_date, name,
        detail: ['Expense', place === name ? '' : place, party, cut > 0 ? 'shared with branches' : ''].filter(Boolean).join(' · '),
        qty: e.qty_unit ? e.qty : null, unit: e.qty_unit ?? null, amount: (paise(e.amount) - cut) / 100, source: 'Expense',
      });
    }
  }
  hits.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));

  const byUnit = new Map<string, number>();
  let withoutQty = 0;
  for (const hit of hits) {
    if (hit.qty === null || !hit.unit) withoutQty += 1;
    else byUnit.set(hit.unit, (byUnit.get(hit.unit) ?? 0) + hit.qty);
  }
  return {
    hits,
    amount: hits.reduce((sum, h) => sum + paise(h.amount), 0) / 100,
    quantities: [...byUnit].map(([unit, qty]) => formatQty(Math.round(qty * 1000) / 1000, unit).trim()).join(' · '),
    withoutQty,
  };
}
