import { firstStatementMonth, isEmptyStatement, itemSummaryHtml, monthItemSummary, monthStatement, statementBalance, statementHtml } from '@/lib/pos/kitchen-statement-utils';
import type { KitchenEntry, KitchenItem } from '@/lib/pos/kitchen-types';

let n = 0;
const entry = (type: KitchenEntry['type'], date: string, amount: number, over: Partial<KitchenEntry> = {}): KitchenEntry => {
  n += 1;
  return {
    id: `e${n}`, type, entry_date: date, party_id: 'v1', item_id: null, qty: null, from_qty: null, amount, paid: type !== 'bought' && type !== 'carried',
    mode: 'cash', category: null, note: null, created_by: 'Owner', created_at: `${date}T10:00:${String(n).padStart(2, '0')}Z`,
    voided_at: null, void_reason: null, replaces_id: null, lines: [], ...over,
  };
};
const items = new Map<string, KitchenItem>([['i1', { id: 'i1', name: 'Milk', unit: 'L' } as KitchenItem]]);
const vendor = { id: 'v1', kind: 'vendor' as const, opening: 1000 };
const today = '2026-12-03';

const books = [
  entry('bought', '2026-10-20', 500),
  entry('paid', '2026-10-25', 200),
  entry('bought', '2026-11-01', 300.5, { lines: [{ id: 'l1', item_id: 'i1', qty: 5, price: 60.1, line_total: 300.5 }] }),
  entry('bought', '2026-11-10', 250, { paid: true, mode: 'upi' }),
  entry('paid', '2026-11-30', 600, { mode: 'bank', note: 'private note' }),
  entry('bought', '2026-11-30', 999, { voided_at: '2026-11-30T12:00:00Z' }),
  entry('carried', '2026-12-01', 100),
  entry('bought', '2026-11-05', 40, { party_id: 'v2' }),
];

describe('monthStatement', () => {
  it('starts at what stood before the month and ends at what stands after it', () => {
    const s = monthStatement(books, vendor, items, '2026-11', today);
    expect(s.openingPaise).toBe(130000);
    expect(s.rows.map((r) => [r.date, r.billPaise, r.paidPaise, r.balancePaise])).toEqual([
      ['2026-11-01', 30050, 0, 160050],
      ['2026-11-10', 25000, 25000, 160050],
      ['2026-11-30', 0, 60000, 100050],
    ]);
    expect([s.billedPaise, s.paidPaise, s.closingPaise, s.bills, s.payments]).toEqual([55050, 85000, 100050, 2, 2]);
    expect(s.rows[0]?.detail).toBe('Milk 5 L');
    expect([s.from, s.to]).toEqual(['2026-11-01', '2026-11-30']);
  });

  it('carries one month into the next, and the running month stops today', () => {
    const november = monthStatement(books, vendor, items, '2026-11', today);
    const december = monthStatement(books, vendor, items, '2026-12', today);
    expect(december.openingPaise).toBe(november.closingPaise);
    expect(december.to).toBe(today);
    expect(december.rows.map((r) => r.title)).toEqual(['Pending from earlier']);
  });

  it('keeps the balance through a month with nothing in it', () => {
    const s = monthStatement([entry('bought', '2026-09-02', 80)], { ...vendor, opening: 0 }, items, '2026-11', today);
    expect([s.openingPaise, s.closingPaise, s.rows.length]).toEqual([8000, 8000, 0]);
    expect(isEmptyStatement(s)).toBe(false);
    expect(isEmptyStatement(monthStatement([], { ...vendor, opening: 0 }, items, '2026-11', today))).toBe(true);
  });

  it('adds deliveries and takes receipts off for a branch, and shows money paid ahead as an advance', () => {
    const branch = { id: 'v1', kind: 'branch' as const, opening: 0 };
    const s = monthStatement([entry('sent', '2026-11-02', 400), entry('received', '2026-11-03', 500)], branch, items, '2026-11', today);
    expect([s.billedPaise, s.paidPaise, s.closingPaise]).toEqual([40000, 50000, -10000]);
    expect(s.rows.map((r) => r.title)).toEqual(['Delivery', 'Payment received']);
    expect(statementBalance(s.closingPaise)).toContain('advance');
  });

  it('offers months from the first entry on', () => {
    expect(firstStatementMonth(books, vendor, today)).toBe('2026-10');
    expect(firstStatementMonth([], vendor, today)).toBe('2026-12');
  });
});

describe('monthItemSummary', () => {
  const line = (qty: number, price: number, item_id = 'i1') => ({ id: `${item_id}-${qty}`, item_id, qty, price, line_total: Math.round(qty * price * 100) / 100 });
  const sends = [
    entry('sent', '2026-11-02', 130, { lines: [line(1.1, 60), line(0.2, 320, 'gone')] }),
    entry('sent', '2026-11-09', 132, { lines: [line(2.2, 60)] }),
    entry('sent', '2026-11-20', 65, { lines: [line(1, 65)] }),
    entry('sent', '2026-11-21', 600, { lines: [line(10, 60)], voided_at: '2026-11-21T12:00:00Z' }),
    entry('sent', '2026-10-30', 600, { lines: [line(10, 60)] }),
    entry('sent', '2026-11-22', 600, { lines: [line(10, 60)], party_id: 'v2' }),
    entry('received', '2026-11-23', 600),
  ];
  const s = monthItemSummary(sends, 'v1', items, '2026-11', today);

  it('adds up each item at each sale price, from this branch and month only', () => {
    expect(s.rows.map((r) => [r.name, r.qty, r.pricePaise, r.totalPaise])).toEqual([
      ['Milk', 3.3, 6000, 19800],
      ['Milk', 1, 6500, 6500],
      ['Removed item', 0.2, 32000, 6400],
    ]);
    expect([s.totalPaise, s.items, s.deliveries]).toEqual([32700, 2, 3]);
  });

  it('agrees with what the statement bills for the month', () => {
    const whole = sends.map((e) => ({ ...e, amount: e.lines.reduce((sum, l) => sum + l.line_total, 0) || e.amount }));
    expect(monthStatement(whole, { id: 'v1', kind: 'branch', opening: 0 }, items, '2026-11', today).billedPaise).toBe(s.totalPaise);
  });

  it('prints the quantity, the sale price per unit and the total', () => {
    const html = itemSummaryHtml({ summary: s, kitchenName: 'Le Laban Central Kitchen', partyName: 'Velachery', madeAt: new Date('2026-12-03T05:00:00Z') });
    expect(html).toContain('Items sent');
    expect(html).toContain('3.3 L');
    expect(html).toContain(' / L');
    expect(html).toContain('327');
  });
});

describe('statementHtml', () => {
  const html = statementHtml({ statement: monthStatement(books, vendor, items, '2026-11', today), kitchenName: 'Le Laban Central Kitchen', partyName: 'Nasco <Dairy>', kind: 'vendor', madeAt: new Date('2026-12-03T05:00:00Z') });

  it('names the month and the vendor safely, and leaves staff notes out', () => {
    expect(html).toContain('November 2026');
    expect(html).toContain('Nasco &lt;Dairy&gt;');
    expect(html).not.toContain('private note');
    expect(html).not.toContain('Owner');
  });

  it('shows the opening balance and the balance due', () => {
    expect(html).toContain('Opening balance');
    expect(html).toContain('Balance due');
    expect(html).toContain('1,000.50');
  });
});
