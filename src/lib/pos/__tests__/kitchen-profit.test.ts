import { buildProfit, costRowFor, profitSheetRows } from '@/lib/pos/kitchen-profit-utils';
import type { KitchenEntry, KitchenPartyKind } from '@/lib/pos/kitchen-types';

const entry = (over: Record<string, unknown>): KitchenEntry => ({ voided_at: null, party_id: null, share_of: null, lines: [], category: null, ...over }) as unknown as KitchenEntry;
const kinds = new Map<string, KitchenPartyKind>([['br', 'branch'], ['v', 'vendor']]);
const amountOf = (statement: ReturnType<typeof buildProfit>, key: string): number | undefined => {
  const line = statement.lines.find((l) => l.kind !== 'blank' && l.key === key);
  return line && line.kind !== 'blank' ? line.amount : undefined;
};

describe('which row a spending category is filed under (task 357)', () => {
  it.each([
    ['Food', 'food'], ['Food Cost', 'food'], ['Staff food', 'staff'], ['Fuel', 'fuel'], ['Gas', 'fuel'], ['Electricity', 'eb'], ['EB bill', 'eb'],
    ['Maintenance', 'asset'], ['Repairs', 'asset'], ['Packaging', 'packing'], ['Cleaning', 'cleaning'], ['Rent', 'rent'],
    ['Salaries', 'salary'], ['Salary advance', 'salary'], ['Bank charges', 'bank'], ['GST', 'govt'], ['Taxi', 'other'],
    ['Printing', 'printing'], ['Branding', 'branding'], ['Transport', 'other'], ['Teem meetings', 'other'], ['', 'other'],
  ])('%s goes under %s', (name, row) => expect(costRowFor(name)).toBe(row));
});

describe('the closing profit (task 357)', () => {
  const entries = [
    entry({ id: 's1', type: 'sent', party_id: 'br', amount: 1000 }),
    entry({ id: 's2', type: 'sent', party_id: 'br', amount: 500.5 }),
    entry({ id: 'c1', type: 'carried', party_id: 'br', amount: 200 }),
    entry({ id: 'b1', type: 'bought', party_id: 'v', amount: 600 }),
    entry({ id: 'c2', type: 'carried', party_id: 'v', amount: 50 }),
    entry({ id: 'e1', type: 'spent', category: 'Food Cost', amount: 100 }),
    entry({ id: 'e2', type: 'spent', category: 'Salary advance', amount: 300 }),
    entry({ id: 'e3', type: 'spent', category: 'Transport', amount: 80 }),
    entry({ id: 'e4', type: 'spent', category: 'Gas', amount: 400 }),
    entry({ id: 'sh', type: 'carried', party_id: 'br', amount: 150, share_of: 'e4' }),
    entry({ id: 'gone', type: 'spent', category: 'Rent', amount: 999, voided_at: 'then' }),
  ];
  const statement = buildProfit({ entries, partyKind: kinds, openingStock: 500, closingStock: 300, days: 10, mg: 120 });

  it('totals the sales, with what was brought forward, and averages them over the days', () => {
    expect(amountOf(statement, 'sales')).toBe(1700.5);
    expect(amountOf(statement, 'average')).toBe(170.05);
  });

  it('works food cost out as opening plus bought plus food spent, less closing', () => {
    // 500 + (600 + 50) + 100 - 300
    expect(amountOf(statement, 'food')).toBe(950);
  });

  it('files each expense under its row, takes the branches\' share off, and leaves out voided entries', () => {
    expect(amountOf(statement, 'salary')).toBe(300);
    expect(amountOf(statement, 'fuel')).toBe(250);
    expect(amountOf(statement, 'other')).toBe(80);
    expect(amountOf(statement, 'rent')).toBe(0);
  });

  it('takes the costs off the sales for the net profit, and MG off that for the shareable profit', () => {
    expect(statement.netProfit).toBe(120.5);
    expect(amountOf(statement, 'mg')).toBe(120);
    expect(statement.shareable).toBe(0.5);
  });

  it('keeps the layout of the sheet and says what a row is made of', () => {
    const labels = statement.lines.flatMap((l) => (l.kind === 'blank' ? [] : [l.label]));
    expect(labels).toEqual([
      'Total sales', 'Average', 'Opening stock', 'Closing stock', 'Food cost', 'Fuel cost', 'EB', 'Asset & maintenance', 'Bank charges and commission',
      'Govt charges and other', 'Packing material', 'Branding and promotion', 'Cleaning material', 'Printing', 'Rent', 'Salary', 'Staff food', 'Other exp',
      'Net profit', 'MG', 'Shareable profit',
    ]);
    const food = statement.lines.find((l) => l.kind !== 'blank' && l.key === 'food');
    expect(food && food.kind !== 'blank' ? food.includes : '').toContain('Bought ₹650');
    const sheet = profitSheetRows('Le Laban November 2026', statement);
    expect(sheet[0]?.[0]).toBe('LE LABAN NOVEMBER 2026');
    expect(sheet.some((row) => row[0] === 'SHAREABLE PROFIT' && row[1] === 0.5)).toBe(true);
  });

  it('counts a spend with no category under Other exp and says so', () => {
    const odd = buildProfit({ entries: [entry({ id: 'x', type: 'spent', amount: 40 })], partyKind: kinds, openingStock: 0, closingStock: 0, days: 1, mg: 0 });
    expect(amountOf(odd, 'other')).toBe(40);
    expect(odd.unfiled).toBe(1);
  });

  it('does not overflow on a zero-day range', () => {
    expect(amountOf(buildProfit({ entries, partyKind: kinds, openingStock: 0, closingStock: 0, days: 0, mg: 0 }), 'average')).toBe(1700.5);
  });
});
