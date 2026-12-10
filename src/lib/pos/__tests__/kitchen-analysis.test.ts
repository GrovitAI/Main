import { analysisCsv, analysisDays, analysisEntries, analysisHeadline, analysisTotal, breakdown, entryTitle, filterAnalysis, type AnalysisFilter, type AnalysisNames } from '../kitchen-analysis-utils';
import type { KitchenEntry } from '../kitchen-types';

jest.mock('@/lib/pos/supabase', () => ({ supabase: {} }));

const names: AnalysisNames = {
  items: new Map([['milk', { name: 'Milk', unit: 'L' }], ['sugar', { name: 'Sugar', unit: 'kg' }], ['cake', { name: 'Milk cake', unit: 'pcs' }]]),
  parties: new Map([['kol', { name: 'Kolathur', kind: 'branch' }], ['dairy', { name: 'Aavin', kind: 'vendor' }]]),
  staff: new Map([['p1', 'Ravi']]),
};

let n = 0;
const entry = (over: Partial<KitchenEntry>): KitchenEntry => ({
  id: 'e' + (n += 1), type: 'spent', entry_date: '2026-12-02', party_id: null, item_id: null, qty: null, from_qty: null,
  amount: 0, paid: true, mode: 'cash', category: null, note: null, created_by: 'Staff', created_at: '2026-12-02T05:00:00Z',
  voided_at: null, void_reason: null, replaces_id: null, lines: [], ...over,
});
const line = (item_id: string, qty: number, total: number) => ({ id: item_id + qty, item_id, qty, price: total / qty, line_total: total });

const gas = entry({ id: 'gas', category: 'Gas', amount: 3000 });
const entries = [
  entry({ id: 'send', type: 'sent', party_id: 'kol', amount: 900, paid: true, mode: null, lines: [line('cake', 10, 900)] }),
  entry({ id: 'old', type: 'carried', party_id: 'kol', amount: 100, paid: false, mode: null }),
  entry({ id: 'money', type: 'received', party_id: 'kol', amount: 500, mode: 'upi', entry_date: '2026-12-03' }),
  entry({ id: 'buy', type: 'bought', party_id: 'dairy', amount: 700, paid: false, mode: null, purchase_category_name: 'Dairy', lines: [line('milk', 10, 600), line('sugar', 2, 100)] }),
  entry({ id: 'owed', type: 'carried', party_id: 'dairy', amount: 50, paid: false, mode: null }),
  gas,
  entry({ id: 'share', type: 'carried', party_id: 'kol', amount: 1000, paid: false, mode: null, share_of: 'gas' }),
  entry({ id: 'advance', category: 'Salary advance', amount: 2000, roster_id: 'p1' }),
  entry({ id: 'vendor-payment', type: 'paid', party_id: 'dairy', amount: 400 }),
  entry({ id: 'deleted', category: 'Gas', amount: 999, voided_at: '2026-12-02T06:00:00Z' }),
];
const all = analysisEntries(entries, names);
const filter = (over: Partial<AnalysisFilter>): AnalysisFilter => ({ side: 'expense', group: null, category: null, partyId: null, item: null, paidBy: null, query: '', ...over });

describe('Task 362: analysis as income and expense', () => {
  it('totals the two sides the way the report does', () => {
    // Sales 900 + 100 brought forward; the share is not a sale. Bought 700 + 50; spent 3000 − 1000 shared + 2000.
    expect(analysisHeadline(all)).toEqual({ sales: 100000, received: 50000, bought: 75000, spent: 400000 });
  });

  it('leaves out vendor payments and deleted entries, so nothing is counted twice', () => {
    expect(all.map((e) => e.id).sort()).toEqual(['advance', 'buy', 'gas', 'money', 'old', 'owed', 'send']);
  });

  it('filters expense by bought or spent, category, vendor and how it was paid', () => {
    expect(filterAnalysis(all, filter({ group: 'bought' })).map((e) => e.id).sort()).toEqual(['buy', 'owed']);
    expect(filterAnalysis(all, filter({ group: 'spent' })).map((e) => e.id).sort()).toEqual(['advance', 'gas']);
    expect(analysisTotal(filterAnalysis(all, filter({ category: 'Gas' })))).toBe(200000);
    expect(analysisTotal(filterAnalysis(all, filter({ partyId: 'dairy' })))).toBe(75000);
    expect(filterAnalysis(all, filter({ paidBy: 'later' })).map((e) => e.id)).toEqual(['buy']);
  });

  it('counts only the matching line when an item is searched or picked', () => {
    const found = filterAnalysis(all, filter({ query: 'milk' }));
    expect(found.map((e) => [e.id, e.paise])).toEqual([['buy', 60000]]);
    expect(analysisTotal(filterAnalysis(all, filter({ item: 'sugar' })))).toBe(10000);
  });

  it('keeps the whole entry when the vendor or category is what matched, and finds a person', () => {
    expect(analysisTotal(filterAnalysis(all, filter({ query: 'dairy' })))).toBe(70000);
    expect(filterAnalysis(all, filter({ query: 'ravi' })).map((e) => e.id)).toEqual(['advance']);
  });

  it('splits a total by category and by item, biggest first', () => {
    const expense = filterAnalysis(all, filter({}));
    expect(breakdown(expense, 'category').map((s) => [s.label, s.paise])).toEqual([
      ['Gas', 200000], ['Salary advance', 200000], ['Dairy', 70000], ['Pending from earlier', 5000],
    ]);
    expect(breakdown(expense, 'item').find((s) => s.key === 'milk')).toMatchObject({ label: 'Milk', paise: 60000, qty: '10 L' });
  });

  it('groups by day with the day’s total, and names each entry', () => {
    const days = analysisDays(all.filter((e) => e.side !== 'expense'));
    expect(days.map((d) => (d.type === 'day' ? [d.date, d.paise] : d.entry.id))).toEqual([['2026-12-03', 50000], 'money', ['2026-12-02', 100000], 'old', 'send']);
    expect(entryTitle(all.find((e) => e.id === 'buy') ?? all[0])).toBe('Milk, Sugar');
  });

  it('exports what is on screen with a matching total', () => {
    const csv = analysisCsv(filterAnalysis(all, filter({ group: 'bought' })), 'Bought', { startDate: '2026-12-01', endDate: '2026-12-31' });
    expect(csv).toContain('"2026-12-02","Bought","Aavin","Dairy","Milk","10","L","600","Pay later"');
    expect(csv).toContain('"TOTAL","","","","","","750",""');
  });
});
