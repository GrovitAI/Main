import { branchActivity, branchDays, branchNote } from '@/lib/pos/kitchen-branch-hub-utils';
import type { KitchenEntry, KitchenParty } from '@/lib/pos/kitchen-types';

let n = 0;
const entry = (type: KitchenEntry['type'], date: string, amount: number, over: Partial<KitchenEntry> = {}): KitchenEntry => {
  n += 1;
  return {
    id: `e${n}`, type, entry_date: date, party_id: 'b1', item_id: null, qty: null, from_qty: null, amount, paid: true,
    mode: 'upi', category: null, note: null, created_by: 'Owner', created_at: `${date}T10:00:${String(n).padStart(2, '0')}Z`,
    voided_at: null, void_reason: null, replaces_id: null, lines: [], ...over,
  };
};
const party = (id: string, kind: 'branch' | 'vendor'): [string, KitchenParty] => [id, { id, kind, name: id } as KitchenParty];
const parties = new Map([party('b1', 'branch'), party('b2', 'branch'), party('v1', 'vendor')]);

const books = [
  entry('sent', '2026-12-04', 100.1),
  entry('sent', '2026-11-20', 900),
  entry('sent', '2026-12-04', 200.2),
  entry('sent', '2026-12-04', 50, { party_id: 'b2' }),
  entry('sent', '2026-12-05', 999, { voided_at: '2026-12-05T11:00:00Z' }),
  entry('received', '2026-11-30', 500),
  entry('bought', '2026-12-04', 70, { party_id: 'v1' }),
];

describe('branchActivity', () => {
  it('adds up the last day of sends and of receipts, leaving deleted ones out', () => {
    const seen = branchActivity(books);
    expect(seen.get('b1')).toEqual({ lastSent: { date: '2026-12-04', amount: 300.3 }, lastReceived: { date: '2026-11-30', amount: 500 } });
    expect(seen.get('b2')?.lastReceived).toBeNull();
    expect(seen.has('v1')).toBe(false);
  });
});

describe('branchNote', () => {
  const label = (day: string) => day;
  const money = (amount: number) => `Rs ${amount}`;
  const sent = branchActivity(books).get('b1');

  it('says what went today, else when something last went', () => {
    expect(branchNote(sent, null, '2026-12-04', label, money)).toBe('Sent Rs 300.3 today');
    expect(branchNote(sent, null, '2026-12-04', label, null)).toBe('Sent today');
    expect(branchNote(sent, null, '2026-12-06', label, money)).toBe('Last sent 2026-12-04');
    expect(branchNote(undefined, '2026-08-01', '2026-12-06', label, money)).toBe('Last entry 2026-08-01');
    expect(branchNote(undefined, null, '2026-12-06', label, money)).toBe('No entries yet');
  });
});

describe('branchDays', () => {
  const none = { partyId: null, query: '', searchable: () => [] as string[] };

  it('groups the sends by day, newest first, with each day’s total', () => {
    const days = branchDays(books, 'sent', parties, none);
    expect(days.map((d) => [d.date, d.total, d.entries.length])).toEqual([['2026-12-04', 350.3, 3], ['2026-11-20', 900, 1]]);
  });

  it('narrows to one branch and to a search', () => {
    expect(branchDays(books, 'sent', parties, { ...none, partyId: 'b2' }).map((d) => d.total)).toEqual([50]);
    expect(branchDays(books, 'sent', parties, { ...none, query: 'mousse', searchable: (e) => [e.amount === 900 ? 'Mango mousse' : ''] }).map((d) => d.total)).toEqual([900]);
    expect(branchDays(books, 'received', parties, none).map((d) => d.total)).toEqual([500]);
  });
});
