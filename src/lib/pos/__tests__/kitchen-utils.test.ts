import {
  allocateAcross,
  stockMovements,
  entryDays,
  madeOnDay,
  batchDayTotals,
  changesToday,
  stockOnDay,
  stockWorth, costsAsOf,
  finishedCountMissing,
  countedOnDay,
  entryBrief,
  enteredNote,
  statementLine,
  itemMoveDays,
  stockUnitValue,
  amountReadBack,
  cleanTypedNumber,
  padKeyFor,
  describeKitchenError,
  figureSize,
  isOfflineError,
  OFFLINE_LOAD_TEXT,
  entryAmountText,
  entryHeadline,
  entrySubline,
  formatEnteredAt,
  formatQty,
  orderCategories,
  shownCategories,
  isMoneyIn,
  isMoneyOut,
  linesTotal,
  matchesSearch,
  monthTotals,
  oftenSent,
  slipText,
  statementRows,
  keepIfSame,
  moneyChangeOn,
  oftenGiven,
  padDisplay,
  padPress,
  stockLevels,
  sumDues,
  typeLabel,
  whatsappUrl,
} from '../kitchen-utils';

/** The figure after the latest statement row, which must tie up with the database's balance. */
const balanceFromEntries = (...[entries, partyId, kind, opening = 0]: Parameters<typeof statementRows>): number =>
  statementRows(entries, partyId, kind, opening)[0]?.balanceAfter ?? opening;
import type { PadKey } from '../kitchen-utils';
import type { KitchenEntry, KitchenItem, KitchenOpenDocument, KitchenPartyBalance } from '../kitchen-types';

const item = (id: string, name: string, unit: KitchenItem['unit'], price: number | null): KitchenItem => ({
  item_kind: price === null ? 'raw_material' : 'finished_good',
  id,
  name,
  unit,
  sell_price: price,
  cost_price: null, packing_price: null, category_id: null,
  stock: 0,
  is_active: true,
  updated_at: '',
});

let seq = 0;
const entry = (over: Partial<KitchenEntry> & Pick<KitchenEntry, 'type'>): KitchenEntry => ({
  id: `e${++seq}`,
  entry_date: '2026-10-04',
  party_id: null,
  item_id: null,
  qty: null,
  from_qty: null,
  amount: 0,
  paid: true,
  mode: null,
  category: null,
  note: null,
  created_by: 'Chef',
  created_at: `2026-10-04T10:00:${String(seq).padStart(2, '0')}Z`,
  voided_at: null,
  void_reason: null,
  replaces_id: null,
  lines: [],
  ...over,
});

const items = new Map<string, KitchenItem>([
  ['i1', item('i1', 'Nutella sauce', 'kg', 900)],
  ['i4', item('i4', 'Custard base', 'pcs', 60)],
]);

const sent = entry({
  type: 'sent',
  party_id: 'b1',
  entry_date: '2026-10-01',
  amount: 4400,
  lines: [
    { id: 'l1', item_id: 'i1', qty: 2, price: 900, line_total: 1800 },
    { id: 'l2', item_id: 'i4', qty: 20, price: 60, line_total: 1200 },
  ],
});
const received = entry({ type: 'received', party_id: 'b1', entry_date: '2026-10-03', amount: 3000, mode: 'upi' });
const boughtLater = entry({ type: 'bought', party_id: 'v1', entry_date: '2026-09-30', amount: 2720, paid: false });
const boughtNow = entry({ type: 'bought', party_id: 'v2', entry_date: '2026-10-04', amount: 3720, paid: true, mode: 'cash' });
const paid = entry({ type: 'paid', party_id: 'v1', entry_date: '2026-10-03', amount: 1500, mode: 'upi' });
const gas = entry({ type: 'spent', category: 'Gas', entry_date: '2026-10-03', amount: 1150, mode: 'cash' });
const voided = entry({ type: 'spent', category: 'Rent', entry_date: '2026-10-02', amount: 99999, mode: 'cash', voided_at: '2026-10-02T12:00:00Z' });
const made = entry({ type: 'made', item_id: 'i1', qty: 4 });
const all = [sent, received, boughtLater, boughtNow, paid, gas, voided, made];

describe('money in and out', () => {
  it('counts a buy as money out only when it was paid on the spot', () => {
    expect(isMoneyOut(boughtNow)).toBe(true);
    expect(isMoneyOut(boughtLater)).toBe(false);
    expect(isMoneyOut(paid)).toBe(true);
    expect(isMoneyOut(gas)).toBe(true);
    expect(isMoneyOut(sent)).toBe(false);
  });

  it('sums the month and skips voided entries and other months', () => {
    const t = monthTotals(all, '2026-10');
    expect(t.moneyIn).toBe(3000);
    expect(t.moneyOut).toBe(3720 + 1500 + 1150);
    expect(t.sent).toBe(4400);
    expect(t.bought).toBe(3720); // the September buy is not this month's
  });
});

describe('give and take', () => {
  it('a branch owes what was sent minus what it paid', () => {
    expect(balanceFromEntries(all, 'b1', 'branch')).toBe(1400);
  });

  it('a vendor is owed the pay-later buys minus payments; a paid-now buy does not count', () => {
    expect(balanceFromEntries(all, 'v1', 'vendor')).toBe(1220);
    expect(balanceFromEntries(all, 'v2', 'vendor')).toBe(0);
  });

  it('a statement runs oldest to newest and is shown newest first', () => {
    const rows = statementRows(all, 'b1', 'branch');
    expect(rows.map((r) => r.entry.type)).toEqual(['received', 'sent']);
    expect(rows.map((r) => r.balanceAfter)).toEqual([1400, 4400]);
  });

  it('a vendor statement keeps the paid-now buy visible at zero effect', () => {
    const rows = statementRows(all, 'v2', 'vendor');
    expect(rows).toHaveLength(1);
    expect(rows[0].balanceAfter).toBe(0);
  });

  it('adds up only what is still owed', () => {
    const balances: KitchenPartyBalance[] = [
      { party_id: 'b1', kind: 'branch', name: 'Kolathur', phone: null, is_active: true, balance: 1400, opening: 0, last_entry_date: null },
      { party_id: 'b2', kind: 'branch', name: 'Velachery', phone: null, is_active: true, balance: -200, opening: 0, last_entry_date: null },
      { party_id: 'v1', kind: 'vendor', name: 'Aavin', phone: null, is_active: true, balance: 1220, opening: 0, last_entry_date: null },
    ];
    expect(sumDues(balances, 'branch')).toBe(1400);
    expect(sumDues(balances, 'vendor')).toBe(1220);
  });
});

describe('pending from earlier and pay later expenses (task 313)', () => {
  const carriedBranch = entry({ type: 'carried', party_id: 'b9', entry_date: '2026-10-31', amount: 56000, paid: false, note: 'October bills' });
  const carriedVendor = entry({ type: 'carried', party_id: 'v9', entry_date: '2026-10-31', amount: 18750, paid: false });
  const rentLater = entry({ type: 'spent', category: 'Rent', party_id: 'v9', entry_date: '2026-11-01', amount: 25000, paid: false });
  const payVendor = entry({ type: 'paid', party_id: 'v9', entry_date: '2026-11-05', amount: 20000, mode: 'bank' });
  const set = [carriedBranch, carriedVendor, rentLater, payVendor];

  it('moves no money for Pending from earlier or a Pay later expense', () => {
    expect(isMoneyOut(carriedVendor)).toBe(false);
    expect(isMoneyIn(carriedBranch)).toBe(false);
    expect(isMoneyOut(rentLater)).toBe(false);
    expect(monthTotals(set, '2026-11').moneyOut).toBe(20000);
  });

  it('adds Pending from earlier on either side, and a Pay later expense to its vendor', () => {
    expect(balanceFromEntries(set, 'b9', 'branch')).toBe(56000);
    expect(balanceFromEntries(set, 'v9', 'vendor')).toBe(18750 + 25000 - 20000);
  });

  it('labels Pending from earlier with whose it is', () => {
    expect(typeLabel('carried')).toBe('Pending from earlier');
    expect(entryHeadline(carriedBranch, { party: 'Egmore' })).toBe('Pending from earlier · Egmore');
    expect(entrySubline(rentLater, items, { party: 'Landlord' })).toBe('pay later · Landlord');
  });
});

describe('when an entry was keyed in (task 382)', () => {
  it('gives the time on its own day and the day with the time otherwise', () => {
    const created = new Date(2026, 11, 31, 16, 12).toISOString();
    expect(enteredNote({ entry_date: '2026-12-31', created_at: created })).toMatch(/4:12/);
    const later = enteredNote({ entry_date: '2026-12-30', created_at: created });
    expect(later).toMatch(/^Entered 31 Dec, /);
    expect(later).toMatch(/4:12/);
  });
});

describe('lines and quantities', () => {
  it('totals lines to the paisa', () => {
    expect(linesTotal([{ qty: 1.5, price: 950 }, { qty: 15, price: 60 }])).toBe(2325);
    expect(linesTotal([{ qty: 0.333, price: 100 }])).toBe(33.3);
  });

  it('formats quantities without trailing noise', () => {
    expect(formatQty(2, 'kg')).toBe('2 kg');
    expect(formatQty(0.5, 'kg')).toBe('0.5 kg');
    expect(formatQty(1.2345, 'L')).toBe('1.235 L');
    expect(formatQty(Number.NaN, 'pcs')).toBe('0 pcs');
  });
});

describe('matching money to what is open', () => {
  const docs: KitchenOpenDocument[] = [
    { entry_id: 'd2', party_id: 'v1', type: 'bought', entry_date: '2026-10-02', amount: 1000, covered: 0, open: 1000, reopened: 0 },
    { entry_id: 'd1', party_id: 'v1', type: 'bought', entry_date: '2026-09-30', amount: 2720, covered: 1500, open: 1220, reopened: 0 },
  ];

  it('covers the oldest first and stops when the money runs out', () => {
    expect(allocateAcross(docs, 1500)).toEqual([
      { entry_id: 'd1', amount: 1220 },
      { entry_id: 'd2', amount: 280 },
    ]);
  });

  it('never covers more than is open, and leaves the rest unmatched', () => {
    expect(allocateAcross(docs, 5000)).toEqual([
      { entry_id: 'd1', amount: 1220 },
      { entry_id: 'd2', amount: 1000 },
    ]);
    expect(allocateAcross(docs, 0)).toEqual([]);
  });
});

describe('labels', () => {
  it('names the entry from the kitchen’s side', () => {
    expect(entryHeadline(sent, { party: 'Kolathur' })).toBe('Sent to Kolathur');
    expect(entryHeadline(paid, { party: 'Aavin' })).toBe('Paid Aavin');
    expect(entryHeadline(gas, {})).toBe('Gas');
    expect(entryHeadline(made, { item: 'Nutella sauce' })).toBe('Made Nutella sauce');
  });

  it('says what was on a send, and how a buy was paid', () => {
    expect(entrySubline(sent, items)).toBe('Nutella sauce 2 kg, Custard base 20 pcs');
    expect(entrySubline(boughtLater, items)).toBe('pay later');
    expect(entrySubline(boughtNow, items)).toBe('paid · Cash');
    expect(entrySubline(made, items)).toBe('+4 kg');
  });

  it('signs money in and out, and leaves stock entries blank', () => {
    expect(entryAmountText(received)).toBe('+₹3,000');
    expect(entryAmountText(paid)).toBe('−₹1,500');
    expect(entryAmountText(sent)).toBe('₹4,400');
    expect(entryAmountText(made)).toBe('');
  });
});

describe('the slip', () => {
  it('lists each line, the total and what the branch now owes', () => {
    const text = slipText({ kitchenName: 'Le Laban Central Kitchen', partyName: 'Kolathur', entry: sent, itemsById: items, balanceAfter: 5800 });
    expect(text).toContain('Nutella sauce  2 kg × ₹900 = ₹1,800');
    expect(text).toContain('Total ₹4,400');
    expect(text.trim().endsWith('Kolathur yet to pay: ₹5,800')).toBe(true);
  });

  it('opens WhatsApp to the number when there is one, with the text filled in', () => {
    expect(whatsappUrl('Hi there', '98765 43210')).toBe('https://wa.me/919876543210?text=Hi%20there');
    expect(whatsappUrl('Hi', null)).toBe('https://wa.me/?text=Hi');
  });
});

describe('search and errors', () => {
  it('matches every word, in any order, ignoring case', () => {
    expect(matchesSearch('nut sauce', 'Nutella sauce')).toBe(true);
    expect(matchesSearch('SAUCE', 'Nutella sauce')).toBe(true);
    expect(matchesSearch('pista', 'Nutella sauce', null)).toBe(false);
    expect(matchesSearch('  ', 'anything')).toBe(true);
  });

  it('turns the database codes into sentences', () => {
    expect(describeKitchenError('P0002 KITCHEN_PARTY_NOT_FOUND', 'x')).toBe('That branch or vendor is no longer in the list.');
    expect(describeKitchenError('22023 KITCHEN_INVALID_MATCH', 'x')).toContain('matched amounts');
    expect(describeKitchenError('something else', 'fallback')).toBe('fallback');
  });
});

describe('expense categories', () => {
  const cat = (name: string, sort_order: number, is_active = true) => ({ id: name, name, sort_order, is_active });
  const spent = (category: string, voided = false) => ({ type: 'spent' as const, category, voided_at: voided ? '2026-10-01T00:00:00Z' : null });

  it('puts the most-used categories first, then the list order, and hides inactive ones', () => {
    const list = [cat('Rent', 10), cat('Gas', 20), cat('Water cans', 100), cat('Old', 30, false)];
    const uses = [spent('Water cans'), spent('water cans'), spent('Gas'), spent('Old'), spent('Old'), spent('Old'), spent('Gas', true)];
    expect(orderCategories(list, uses).map((c) => c.name)).toEqual(['Water cans', 'Gas', 'Rent']);
  });

  it('shows the first few and pulls the chosen one in when it sits further down', () => {
    const ordered = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((n, i) => cat(n, i));
    expect(shownCategories(ordered, null).map((c) => c.name)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(shownCategories(ordered, 'C').map((c) => c.name)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(shownCategories(ordered, 'G').map((c) => c.name)).toEqual(['A', 'B', 'C', 'D', 'G']);
    expect(shownCategories(ordered, 'Missing').map((c) => c.name)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('counts uses on Bought too, as Spent and Bought share one list (task 255)', () => {
    const list = [cat('Rent', 0), cat('Dairy', 0), cat('Gas', 0)];
    const bought = (name: string | null) => ({ type: 'bought' as const, category: null, purchase_category_name: name, voided_at: null });
    expect(orderCategories(list, [bought('Dairy'), bought('dairy'), spent('Gas'), bought(null)]).map((c) => c.name)).toEqual(['Dairy', 'Gas', 'Rent']);
  });
});

describe('figureSize (task 260)', () => {
  it('keeps the full size while the figure fits, then shrinks with its length down to a floor', () => {
    expect(figureSize('₹12,345', 22, 10)).toBe(22);
    expect(figureSize('₹12,34,567.50', 22, 10)).toBe(16);
    expect(figureSize('₹1,23,45,67,890.00', 46, 11, 28)).toBe(28);
  });
});

describe('offline loads (task 256)', () => {
  it('says the server could not be reached for a load, but not for a save', () => {
    expect(isOfflineError('TypeError: Failed to fetch')).toBe(true);
    expect(isOfflineError('TypeError: Network request failed')).toBe(true);
    expect(isOfflineError('KITCHEN_INVALID')).toBe(false);
    expect(describeKitchenError(' TypeError: Failed to fetch', 'Unable to load your kitchen permissions.')).toBe(OFFLINE_LOAD_TEXT);
    expect(describeKitchenError(' TypeError: Failed to fetch', 'Unable to save the entry.')).toBe('Unable to save the entry.');
  });
});

describe('formatEnteredAt', () => {
  it('gives the day and the clock time, and nothing for a bad stamp', () => {
    const text = formatEnteredAt('2026-10-04T18:02:00+05:30');
    expect(text).toMatch(/Oct/);
    expect(text).toMatch(/\d{1,2}:\d{2}/);
    expect(formatEnteredAt('not a date')).toBe('');
  });
});

describe('opening balances', () => {
  const sent = entry({ type: 'sent', party_id: 'b9', amount: 300, entry_date: '2026-10-02' });
  const got = entry({ type: 'received', party_id: 'b9', amount: 1000, entry_date: '2026-10-03' });

  it('starts the figure at what stood before the app', () => {
    expect(balanceFromEntries([sent, got], 'b9', 'branch')).toBe(-700);
    expect(balanceFromEntries([sent, got], 'b9', 'branch', 1200)).toBe(500);
    expect(balanceFromEntries([sent, got], 'b9', 'branch', -50)).toBe(-750);
  });

  it('runs the statement from the opening figure', () => {
    const rows = statementRows([sent, got], 'b9', 'branch', 1200);
    expect(rows.map((r) => r.balanceAfter)).toEqual([500, 1500]);
  });
});

describe('oftenSent (task 216)', () => {
  const line = (item_id: string, qty: number) => ({ id: item_id + qty, item_id, qty, price: 10, line_total: qty * 10 });
  it('ranks a branch\'s items by sends, keeps the latest quantity and skips voids and other branches', () => {
    const list = [
      entry({ type: 'sent', party_id: 'p1', entry_date: '2026-10-01', lines: [line('mousse', 10), line('sauce', 2)] }),
      entry({ type: 'sent', party_id: 'p1', entry_date: '2026-10-03', lines: [line('mousse', 24)] }),
      entry({ type: 'sent', party_id: 'p1', entry_date: '2026-10-04', voided_at: '2026-10-04T11:00:00Z', lines: [line('sauce', 9), line('cup', 5)] }),
      entry({ type: 'sent', party_id: 'p2', lines: [line('cup', 50), line('cup', 50)] }),
      entry({ type: 'bought', party_id: 'p1', lines: [line('milk', 30)] }),
    ];
    expect(oftenSent(list, 'p1')).toEqual([{ itemId: 'mousse', times: 2, lastQty: 24 }, { itemId: 'sauce', times: 1, lastQty: 2 }]);
    expect(oftenSent(list, 'p1', 1).map((r) => r.itemId)).toEqual(['mousse']);
    expect(oftenSent(list, 'nobody')).toEqual([]);
  });
});

describe('amountReadBack', () => {
  it('reads large amounts back the Indian way', () => {
    expect(amountReadBack('112000')).toBe('₹1,12,000 · 1.12 lakh');
    expect(amountReadBack('2500')).toBe('₹2,500');
    expect(amountReadBack('15000000')).toBe('₹1,50,00,000 · 1.5 crore');
    expect(amountReadBack('100000')).toBe('₹1,00,000 · 1 lakh');
  });
  it('stays quiet for small, empty or unreadable amounts', () => {
    expect(amountReadBack('999')).toBeNull();
    expect(amountReadBack('')).toBeNull();
    expect(amountReadBack('12a')).toBeNull();
  });
});

describe('stockLevels', () => {
  test('measures against the latest count, low at a quarter or less, out at zero', () => {
    const entries = [
      entry({ type: 'count', item_id: 'a', qty: 40, entry_date: '2026-10-01' }),
      entry({ type: 'count', item_id: 'a', qty: 56, entry_date: '2026-10-12' }),
      entry({ type: 'count', item_id: 'b', qty: 8, entry_date: '2026-10-14' }),
      entry({ type: 'count', item_id: 'c', qty: 99, entry_date: '2026-10-15', voided_at: '2026-10-15T12:00:00Z' }),
    ];
    const levels = stockLevels(entries, [{ id: 'a', stock: 40 }, { id: 'b', stock: 1.2 }, { id: 'c', stock: 0 }, { id: 'd', stock: 12 }, { id: 'e', stock: 70 }]);
    expect(levels.get('a')).toEqual({ ref: 56, countedOn: '2026-10-12', state: 'ok', share: 40 / 56 });
    expect(levels.get('b')?.state).toBe('low');
    // A voided count is ignored; zero stock is out with or without a count.
    expect(levels.get('c')).toEqual({ ref: null, countedOn: null, state: 'out', share: 0 });
    expect(levels.get('d')).toEqual({ ref: null, countedOn: null, state: 'unknown', share: 0 });
  });
  test('stock grown past the last count fills the bar instead of overflowing it', () => {
    const levels = stockLevels([entry({ type: 'count', item_id: 'a', qty: 20 })], [{ id: 'a', stock: 50 }]);
    expect(levels.get('a')).toMatchObject({ ref: 50, share: 1, state: 'ok' });
  });
});

describe('padPress and padDisplay', () => {
  const typed = (keys: readonly PadKey[]): string => keys.reduce<string>((v, k) => padPress(v, k), '');
  it('types rupees and up to two paise digits after one point', () => {
    expect(typed(['1', '2', '3', '4', '.', '5', '0', '9'])).toBe('1234.50');
    expect(typed(['5', '.', '.', '2'])).toBe('5.2');
  });
  it('starts a lone point as zero and drops a leading zero', () => {
    expect(typed(['.', '7', '5'])).toBe('0.75');
    expect(typed(['0', '0', '8'])).toBe('8');
  });
  it('stops at nine rupee digits and deletes one character at a time', () => {
    expect(typed(['9', '9', '9', '9', '9', '9', '9', '9', '9', '9'])).toBe('999999999');
    expect(typed(['1', '.', '5', 'del', 'del'])).toBe('1');
  });
  it('shows the amount as typed, grouped the Indian way', () => {
    expect(padDisplay('')).toBe('₹0');
    expect(padDisplay('112000')).toBe('₹1,12,000');
    expect(padDisplay('12.')).toBe('₹12.');
    expect(padDisplay('1234.5')).toBe('₹1,234.5');
  });
});

describe('moneyChangeOn', () => {
  it('adds the day to cash or bank by mode, with transfers, skipping voided entries and other days', () => {
    const day = '2026-10-16';
    const entries = [
      entry({ type: 'received', amount: 850, mode: 'cash', entry_date: day }),
      entry({ type: 'received', amount: 2000, mode: 'upi', entry_date: day }),
      entry({ type: 'spent', amount: 150, mode: null, entry_date: day }),
      entry({ type: 'bought', amount: 400, paid: false, entry_date: day }),
      entry({ type: 'paid', amount: 300, mode: 'bank', entry_date: day }),
      entry({ type: 'received', amount: 999, mode: 'cash', entry_date: day, voided_at: '2026-10-16T08:00:00Z' }),
      entry({ type: 'received', amount: 500, mode: 'cash', entry_date: '2026-10-15' }),
    ];
    const moves = [{ move_date: day, from_account: 'cash' as const, amount_paise: 50000 }, { move_date: '2026-10-15', from_account: 'bank' as const, amount_paise: 100 }];
    expect(moneyChangeOn(entries, moves, day)).toEqual({ cash: 850 - 150 - 500, bank: 2000 - 300 + 500 });
  });
  it('takes money moved into drawings out, and puts money put back in (task 289)', () => {
    const day = '2026-10-22';
    const drawings = [{ draw_date: day, kind: 'in' as const, account: 'cash' as const, amount_paise: 200000 },
      { draw_date: day, kind: 'back' as const, account: 'bank' as const, amount_paise: 50000 },
      { draw_date: '2026-10-21', kind: 'in' as const, account: 'bank' as const, amount_paise: 999 }];
    expect(moneyChangeOn([], [], day, drawings)).toEqual({ cash: -2000, bank: 500 });
  });
});

describe('give to the kitchen (task 242)', () => {
  it('names the move and lists its lines, with no amount', () => {
    const items = new Map([['m', item('m', 'Milk', 'L', null)]]);
    const gave = entry({ type: 'issued', lines: [{ id: 'l1', item_id: 'm', qty: 12, price: 0, line_total: 0 }] });
    expect(entryHeadline(gave, {})).toBe('Given to the kitchen');
    expect(entrySubline(gave, items)).toBe('Milk 12 L');
    expect(entryAmountText(gave)).toBe('');
  });
  it('offers the raw materials most often given, with the last quantity', () => {
    const a = entry({ type: 'issued', entry_date: '2026-10-10', created_at: '2026-10-10T05:00:00Z', lines: [{ id: '1', item_id: 'm', qty: 10, price: 0, line_total: 0 }] });
    const b = entry({ type: 'issued', entry_date: '2026-10-12', created_at: '2026-10-12T05:00:00Z', lines: [{ id: '2', item_id: 'm', qty: 14, price: 0, line_total: 0 }, { id: '3', item_id: 's', qty: 2, price: 0, line_total: 0 }] });
    const voided = entry({ type: 'issued', voided_at: '2026-10-12T06:00:00Z', lines: [{ id: '4', item_id: 'x', qty: 1, price: 0, line_total: 0 }] });
    expect(oftenGiven([a, b, voided])).toEqual([{ itemId: 'm', times: 2, lastQty: 14 }, { itemId: 's', times: 1, lastQty: 2 }]);
  });
});

describe('keepIfSame (task 250)', () => {
  it('keeps the list already held when a reload finds nothing new', () => {
    const held = [{ id: 'a', stock: 4 }];
    expect(keepIfSame(held, [{ id: 'a', stock: 4 }])).toBe(held);
    const changed = [{ id: 'a', stock: 5 }];
    expect(keepIfSame(held, changed)).toBe(changed);
    expect(keepIfSame(held, null)).toBe(held);
  });
});

describe('typing figures on a computer (task 293)', () => {
  it('maps keyboard keys onto the number pad', () => {
    expect(padKeyFor('7')).toBe('7');
    expect(padKeyFor('.')).toBe('.');
    expect(padKeyFor(',')).toBe('.');
    expect(padKeyFor('Backspace')).toBe('del');
    expect(padKeyFor('Delete')).toBe('del');
    expect(padKeyFor('a')).toBeNull();
    expect(padKeyFor('Enter')).toBeNull();
  });

  it('keeps digits and one point, with a cap on the places after it', () => {
    expect(cleanTypedNumber('12.345', 3)).toBe('12.345');
    expect(cleanTypedNumber('12.3456', 3)).toBe('12.345');
    expect(cleanTypedNumber('1,250.50', 2)).toBe('1250.50');
    expect(cleanTypedNumber('.5', 3)).toBe('0.5');
    expect(cleanTypedNumber('1.2.3', 3)).toBe('1.23');
    expect(cleanTypedNumber('007', 3)).toBe('7');
    expect(cleanTypedNumber('0.5', 3)).toBe('0.5');
    expect(cleanTypedNumber('2 kg', 3)).toBe('2');
    expect(cleanTypedNumber('12.9', 0)).toBe('12');
    expect(cleanTypedNumber('', 2)).toBe('');
    expect(cleanTypedNumber('1234567890123', 2)).toBe('123456789');
  });
});

describe('stockMovements (task 300)', () => {
  const made = (over: Partial<KitchenEntry> & Pick<KitchenEntry, 'type'>): KitchenEntry => entry({ entry_date: '2026-11-05', ...over });
  const line = (item_id: string, qty: number) => ({ id: item_id, item_id, qty, price: 1, line_total: qty });

  it('walks back from the stock now, and one month closes where the next opens', () => {
    const items = [{ id: 'a', stock: 12 }];
    const entries = [
      made({ type: 'bought', entry_date: '2026-10-20', lines: [line('a', 30)] }),
      made({ type: 'sent', entry_date: '2026-10-25', lines: [line('a', 10)] }),
      made({ type: 'made', entry_date: '2026-11-02', item_id: 'a', qty: 5 }),
      made({ type: 'issued', entry_date: '2026-11-03', lines: [line('a', 3)] }),
      made({ type: 'count', entry_date: '2026-11-04', item_id: 'a', qty: 12, from_qty: 22 }),
      made({ type: 'sent', entry_date: '2026-11-04', lines: [line('a', 100)], voided_at: '2026-11-04T10:00:00Z' }),
    ];
    const oct = stockMovements(entries, items, '2026-10-01', '2026-10-31').get('a');
    const nov = stockMovements(entries, items, '2026-11-01', '2026-11-30').get('a');
    expect(nov).toEqual({ opening: 20, in: 5, out: 3, counted: -10, closing: 12 });
    expect(oct).toEqual({ opening: 0, in: 30, out: 10, counted: 0, closing: 20 });
    expect(oct?.closing).toBe(nov?.opening);
  });

  it('values raw materials at the last price paid and finished goods at rate + packing', () => {
    const last = new Map([['r', 40]]);
    expect(stockUnitValue({ id: 'r', item_kind: 'raw_material', cost_price: 30 }, last)).toBe(40);
    expect(stockUnitValue({ id: 'x', item_kind: 'raw_material', cost_price: 30 }, last)).toBe(30);
    expect(stockUnitValue({ id: 'f', item_kind: 'finished_good', cost_price: 91.5, packing_price: 11 }, last)).toBe(102.5);
    expect(stockUnitValue({ id: 'g', item_kind: 'finished_good', cost_price: null }, last)).toBeNull();
  });

  it('values an item with no cost at its sale price', () => {
    const last = new Map([['r', 40]]);
    expect(stockUnitValue({ id: 's', item_kind: 'finished_good', cost_price: null, sell_price: 77 }, last)).toBe(77);
    expect(stockUnitValue({ id: 'x', item_kind: 'raw_material', cost_price: null, sell_price: 89.5 }, last)).toBe(89.5);
    expect(stockUnitValue({ id: 'r', item_kind: 'raw_material', cost_price: null, sell_price: 89.5 }, last)).toBe(40);
    expect(stockUnitValue({ id: 'f', item_kind: 'finished_good', cost_price: 50, sell_price: 77 }, last)).toBe(50);
    expect(stockUnitValue({ id: 'n', item_kind: 'raw_material', cost_price: null, sell_price: null }, last)).toBeNull();
  });
});

describe('clean statements and item movements (task 301)', () => {
  const lineOf = (item_id: string, qty: number, price = 10) => ({ id: item_id + qty, item_id, qty, price, line_total: qty * price });
  const items = new Map([['a', { id: 'a', name: 'Fazea base', unit: 'pcs' }], ['b', { id: 'b', name: 'Milk', unit: 'L' }]]) as unknown as ReadonlyMap<string, KitchenItem>;

  it('says how many items on a statement row, or names the one', () => {
    expect(statementLine(entry({ type: 'sent', lines: [lineOf('a', 5), lineOf('b', 2)] }), items)).toEqual({ title: 'Sent · 2 items', subtitle: 'Fazea base, Milk' });
    expect(statementLine(entry({ type: 'sent', lines: [lineOf('a', 5)] }), items)).toEqual({ title: 'Sent · Fazea base', subtitle: '5 pcs' });
    expect(statementLine(entry({ type: 'bought', paid: false, lines: [lineOf('b', 2)] }), items).subtitle).toBe('2 L · pay later');
  });

  it('shows only this item on its movements, a day at a time, without voided entries', () => {
    const days = itemMoveDays([
      entry({ type: 'sent', entry_date: '2026-11-05', created_at: '2026-11-05T10:00:00Z', lines: [lineOf('a', 3), lineOf('b', 9)] }),
      entry({ type: 'made', entry_date: '2026-11-05', created_at: '2026-11-05T09:00:00Z', item_id: 'a', qty: 10 }),
      entry({ type: 'sent', entry_date: '2026-11-05', created_at: '2026-11-05T08:00:00Z', lines: [lineOf('a', 50)], voided_at: '2026-11-05T09:30:00Z' }),
      entry({ type: 'sent', entry_date: '2026-11-04', created_at: '2026-11-04T08:00:00Z', lines: [lineOf('b', 1)] }),
      entry({ type: 'count', entry_date: '2026-11-03', created_at: '2026-11-03T08:00:00Z', item_id: 'a', qty: 4, from_qty: 6 }),
    ], 'a');
    expect(days.map((d) => [d.date, d.net])).toEqual([['2026-11-05', 7], ['2026-11-03', -2]]);
    expect(days[0]?.moves.map((m) => [m.change, m.value])).toEqual([[-3, 30], [10, null]]);
  });
});

describe('entryBrief (task 303)', () => {
  const items = new Map([['a', { id: 'a', name: 'Fazea base', unit: 'pcs' }], ['b', { id: 'b', name: 'Milk', unit: 'L' }]]) as unknown as ReadonlyMap<string, KitchenItem>;
  const lineOf = (item_id: string, qty: number) => ({ id: item_id, item_id, qty, price: 10, line_total: qty * 10 });

  it('says how many items, then their names; one item keeps its quantity', () => {
    expect(entryBrief(entry({ type: 'sent', lines: [lineOf('a', 5), lineOf('b', 2)] }), items)).toBe('2 items · Fazea base, Milk');
    expect(entryBrief(entry({ type: 'bought', paid: false, lines: [lineOf('a', 5), lineOf('b', 2)] }), items)).toBe('2 items · pay later · Fazea base, Milk');
    expect(entryBrief(entry({ type: 'sent', lines: [lineOf('a', 5)] }), items)).toBe('Fazea base 5 pcs');
  });
});

describe('entryDays (task 304)', () => {
  it('groups the batches that still count by day, newest first', () => {
    const days = entryDays([
      entry({ type: 'made', entry_date: '2026-11-04', created_at: '2026-11-04T08:00:00Z', item_id: 'a', qty: 3 }),
      entry({ type: 'made', entry_date: '2026-11-05', created_at: '2026-11-05T08:00:00Z', item_id: 'a', qty: 5 }),
      entry({ type: 'made', entry_date: '2026-11-05', created_at: '2026-11-05T09:00:00Z', item_id: 'b', qty: 7 }),
      entry({ type: 'made', entry_date: '2026-11-05', created_at: '2026-11-05T10:00:00Z', item_id: 'b', qty: 9, voided_at: '2026-11-05T11:00:00Z' }),
      entry({ type: 'count', entry_date: '2026-11-05', item_id: 'a', qty: 1 }),
    ], ['made']);
    expect(days.map((d) => [d.date, d.entries.map((e) => e.qty)])).toEqual([['2026-11-05', [7, 5]], ['2026-11-04', [3]]]);
  });
});

describe('staff tools (task 306)', () => {
  const items = new Map([['a', { id: 'a', name: 'Fazea base', unit: 'pcs' }], ['b', { id: 'b', name: 'Milk', unit: 'L' }]]) as unknown as ReadonlyMap<string, KitchenItem>;
  const made = (item_id: string, qty: number, extra: Partial<KitchenEntry> = {}): KitchenEntry => entry({ type: 'made', entry_date: '2026-11-05', item_id, qty, ...extra });

  it('adds up what was made on a day, leaving out deleted batches and other days', () => {
    const list = [made('a', 29), made('a', 43), made('b', 2.5), made('a', 100, { voided_at: '2026-11-05T10:00:00Z' }), made('a', 7, { entry_date: '2026-11-04' })];
    expect(madeOnDay(list, '2026-11-05').get('a')).toBe(72);
    expect(batchDayTotals(list.slice(0, 3), items)).toBe('Fazea base +72 pcs · Milk +2.5 L');
  });

  it('counts an edit once and a delete once, only today', () => {
    const dayOf = (iso: string): string => iso.slice(0, 10);
    const list = [
      entry({ type: 'sent', voided_at: '2026-11-05T10:00:00Z', void_reason: 'Edited', created_at: '2026-11-04T10:00:00Z' }),
      entry({ type: 'sent', replaces_id: 'x', created_at: '2026-11-05T10:00:00Z' }),
      entry({ type: 'made', voided_at: '2026-11-05T11:00:00Z', void_reason: null, created_at: '2026-11-05T09:00:00Z' }),
      entry({ type: 'made', voided_at: '2026-11-04T11:00:00Z', void_reason: null, created_at: '2026-11-04T09:00:00Z' }),
    ];
    expect(changesToday(list, '2026-11-05', dayOf)).toBe(2);
  });

});

// Task 321: a count for an earlier day is checked against that day's closing stock.
describe('counting an earlier day', () => {
  const line = (item_id: string, qty: number) => ({ id: `${item_id}-${qty}`, item_id, qty, price: 1, line_total: qty });
  const list = [
    entry({ type: 'made', entry_date: '2026-11-10', item_id: 'a', qty: 50 }),
    entry({ type: 'sent', entry_date: '2026-11-12', lines: [line('a', 10)] }),
    entry({ type: 'count', entry_date: '2026-11-13', item_id: 'a', qty: 35, from_qty: 40, created_at: '2026-11-14T03:00:00Z' }),
    entry({ type: 'count', entry_date: '2026-11-13', item_id: 'a', qty: 36, from_qty: 35, created_at: '2026-11-14T04:00:00Z' }),
    entry({ type: 'made', entry_date: '2026-11-15', item_id: 'a', qty: 20 }),
    entry({ type: 'bought', entry_date: '2026-11-15', lines: [line('b', 4)] }),
    entry({ type: 'made', entry_date: '2026-11-16', item_id: 'a', qty: 99, voided_at: '2026-11-16T10:00:00Z' }),
  ];
  const items = [{ id: 'a', stock: 56 }, { id: 'b', stock: 9 }];

  it('takes away everything dated after the day, counts by their difference, deleted entries left out', () => {
    expect(stockOnDay(list, items, '2026-11-15')).toEqual(new Map([['a', 56], ['b', 9]]));
    expect(stockOnDay(list, items, '2026-11-14')).toEqual(new Map([['a', 36], ['b', 5]]));
    expect(stockOnDay(list, items, '2026-11-12').get('a')).toBe(40);
    expect(stockOnDay(list, items, '2026-11-11').get('a')).toBe(50);
  });

  it('shows the latest count of the day', () => {
    expect(countedOnDay(list, '2026-11-13').get('a')).toBe(36);
    expect(countedOnDay(list, '2026-11-12').size).toBe(0);
  });
});

// Task 324: what each kind of stock was worth at the start and end, for Month close.
describe('closing stock worth', () => {
  const item = (id: string, kind: 'raw_material' | 'finished_good', cost: number | null, active = true) =>
    ({ id, name: id, item_kind: kind, unit: 'kg', sell_price: null, cost_price: cost, packing_price: kind === 'finished_good' ? 5 : null, category_id: null, stock: 0, is_active: active, updated_at: '' }) as unknown as KitchenItem;
  const items = [item('r1', 'raw_material', 100), item('r2', 'raw_material', null), item('g1', 'finished_good', 20), item('old', 'raw_material', 9, false)];
  const moves = new Map([
    ['r1', { opening: 2, in: 1, out: 0, counted: 0, closing: 3 }], ['r2', { opening: 0, in: 4, out: 0, counted: 0, closing: 4 }],
    ['g1', { opening: -1, in: 10, out: 1, counted: 0, closing: 8 }], ['old', { opening: 5, in: 0, out: 0, counted: 0, closing: 5 }],
  ]);
  it('values raw materials at the last price paid and leaves out what has no price', () => {
    expect(stockWorth(items, moves, new Map([['r1', 120]]), 'raw_material')).toEqual({ opening: 240, closing: 360, unpriced: 1 });
  });
  it('values finished goods at rate plus packing and never below zero', () => {
    expect(stockWorth(items, moves, new Map(), 'finished_good')).toEqual({ opening: 0, closing: 200, unpriced: 0 });
  });
});

// Task 325: Home warns the next morning when the finished goods were not counted.
describe('missed finished-goods count', () => {
  const goods = [{ id: 'g', item_kind: 'finished_good' as const, is_active: true }, { id: 'r', item_kind: 'raw_material' as const, is_active: true }];
  const count = (item_id: string, entry_date: string, extra: Partial<KitchenEntry> = {}) => entry({ type: 'count', item_id, qty: 1, from_qty: 1, entry_date, ...extra });
  it('warns only when no finished good was counted that day', () => {
    expect(finishedCountMissing([], goods, '2026-11-18')).toBe(true);
    expect(finishedCountMissing([count('r', '2026-11-18')], goods, '2026-11-18')).toBe(true);
    expect(finishedCountMissing([count('g', '2026-11-18', { voided_at: '2026-11-18T10:00:00Z' })], goods, '2026-11-18')).toBe(true);
    expect(finishedCountMissing([count('g', '2026-11-18')], goods, '2026-11-18')).toBe(false);
    expect(finishedCountMissing([], goods.slice(1), '2026-11-18')).toBe(false);
  });
});

// Task 376: stock is worth the price paid on that day, not the newest price.
describe('prices on a day', () => {
  const buy = (id: string, date: string, item: string, price: number): KitchenEntry =>
    ({ id, type: 'bought', entry_date: date, created_at: date + 'T10:00:00Z', voided_at: null, lines: [{ id: id + 'l', item_id: item, qty: 1, price, line: price }] }) as unknown as KitchenEntry;
  const buys = [buy('b1', '2026-11-04', 'a', 365), buy('b2', '2026-12-19', 'a', 925), buy('b3', '2026-12-21', 'a', 837.5), buy('b4', '2026-11-10', 'n', 617)];
  it('takes the last buy on or before the day', () => {
    expect(costsAsOf(buys, '2026-11-30').get('a')).toBe(365);
    expect(costsAsOf(buys, '2026-12-20').get('a')).toBe(925);
    expect(costsAsOf(buys, '2026-12-31').get('a')).toBe(837.5);
  });
  it('takes the first later buy when nothing was bought yet', () => {
    expect(costsAsOf(buys, '2026-10-31').get('a')).toBe(365);
    expect(costsAsOf(buys, '2026-10-31').get('n')).toBe(617);
  });
  it('values the opening and the closing at their own prices', () => {
    const items = [{ id: 'a', name: 'a', item_kind: 'raw_material', unit: 'pcs', sell_price: null, cost_price: null, packing_price: null, category_id: null, stock: 0, is_active: true, updated_at: '' }] as unknown as KitchenItem[];
    const moves = new Map([['a', { opening: 80, in: 0, out: 0, counted: 0, closing: 108 }]]);
    expect(stockWorth(items, moves, costsAsOf(buys, '2026-10-31'), 'raw_material', costsAsOf(buys, '2026-12-20'))).toEqual({ opening: 29200, closing: 99900, unpriced: 0 });
  });
});
