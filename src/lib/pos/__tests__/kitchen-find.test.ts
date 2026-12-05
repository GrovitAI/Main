import { findEntries } from '@/lib/pos/kitchen-find-utils';
import type { KitchenEntry } from '@/lib/pos/kitchen-types';

const entry = (over: Record<string, unknown>): KitchenEntry => ({ voided_at: null, party_id: null, share_of: null, lines: [], note: null, category: null, subcategory: null, particular_id: null, qty: null, qty_unit: null, ...over }) as unknown as KitchenEntry;
const items = new Map([['m', { name: 'Milk', unit: 'L' as const }], ['s', { name: 'Sugar', unit: 'kg' as const }]]);
const parties = new Map([['v', { name: 'Nasco Dairy' }]]);
const entries = [
  entry({ id: 'b', type: 'bought', entry_date: '2026-11-19', party_id: 'v', amount: 900, lines: [{ id: '1', item_id: 'm', qty: 10, line_total: 600 }, { id: '2', item_id: 's', qty: 5, line_total: 300 }] }),
  entry({ id: 'x', type: 'spent', entry_date: '2026-12-04', amount: 700, note: 'Milk', particular_id: 'p', category: 'Food Cost' }),
  entry({ id: 'y', type: 'spent', entry_date: '2026-12-01', amount: 130, note: 'Milk', particular_id: 'p', category: 'Food Cost', qty: 2, qty_unit: 'L' }),
  entry({ id: 'sh', type: 'carried', entry_date: '2026-12-04', amount: 200, share_of: 'x' }),
  entry({ id: 'gone', type: 'spent', entry_date: '2026-12-02', amount: 999, note: 'Milk', particular_id: 'p', voided_at: 'then' }),
];

describe('finding by name in Analytics (task 353)', () => {
  it('finds a thing whether it was bought or spent, and totals it', () => {
    const found = findEntries(entries, 'purchases', 'milk', { items, parties });
    expect(found.hits.map((h) => [h.source, h.amount])).toEqual([['Expense', 500], ['Expense', 130], ['Bought', 600]]);
    expect(found.amount).toBe(1230);
    expect(found.quantities).toBe('12 L');
    expect(found.withoutQty).toBe(1);
  });

  it('finds by vendor, and keeps to what the kind covers', () => {
    expect(findEntries(entries, 'purchases', 'nasco', { items, parties }).hits).toHaveLength(2);
    expect(findEntries(entries, 'sales', 'milk', { items, parties }).hits).toHaveLength(0);
  });
});
