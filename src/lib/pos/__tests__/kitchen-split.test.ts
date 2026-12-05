import { choiceFrom, choiceShares, isShare, kitchenKeeps, shareTotal, sharesOf, splitAmounts, splitLabel } from '@/lib/pos/kitchen-split-utils';
import { describeAccessError, entryHeadline, entrySubline } from '@/lib/pos/kitchen-utils';
import type { KitchenEntry } from '@/lib/pos/kitchen-types';

const share = { id: 's1', type: 'carried', share_of: 'x1', voided_at: null, note: 'Share of Electricity', amount: 3000, party_id: 'b1', lines: [] } as unknown as KitchenEntry;

describe('splitting an expense (task 352)', () => {
  it('divides the bill equally among the ticked branches, to the paisa', () => {
    expect(splitAmounts(9000, { ticked: ['a', 'b', 'c'], fixed: {} })).toEqual({ a: 3000, b: 3000, c: 3000 });
    const odd = splitAmounts(1000, { ticked: ['a', 'b', 'c'], fixed: {} });
    expect(odd).toEqual({ a: 333.34, b: 333.33, c: 333.33 });
    expect(shareTotal(Object.values(odd).map((amount) => ({ amount })))).toBe(1000);
  });

  it('keeps a typed amount and divides what is left among the rest', () => {
    expect(splitAmounts(9000, { ticked: ['a', 'b', 'c'], fixed: { a: '5000' } })).toEqual({ a: 5000, b: 2000, c: 2000 });
    expect(choiceShares(9000, { ticked: ['a', 'b'], fixed: { a: '9500' } })).toEqual([{ party_id: 'a', amount: 9500 }]);
    expect(kitchenKeeps(9000, choiceShares(9000, { ticked: ['a', 'b'], fixed: { a: '3000', b: '2500' } }))).toBe(3500);
    expect(choiceShares(0, { ticked: ['a'], fixed: {} })).toEqual([]);
  });

  it('opens a saved split as equal only when it was', () => {
    expect(choiceFrom(1000, [{ party_id: 'a', amount: 333.33 }, { party_id: 'b', amount: 333.34 }, { party_id: 'c', amount: 333.33 }]).fixed).toEqual({});
    expect(choiceFrom(9000, [{ party_id: 'a', amount: 3000 }, { party_id: 'b', amount: 2500 }]).fixed).toEqual({ a: '3000', b: '2500' });
  });

  it('adds in paise, and says what the kitchen keeps', () => {
    const shares = [{ party_id: 'a', amount: 0.1 }, { party_id: 'b', amount: 0.2 }];
    expect(shareTotal(shares)).toBe(0.3);
    expect(kitchenKeeps(0.3, shares)).toBe(0);
    expect(kitchenKeeps(0.2, shares)).toBeLessThan(0);
    expect(splitLabel([])).toBeNull();
    expect(splitLabel([{ party_id: 'a', amount: 3000 }])).toContain('1 branch');
  });

  it('knows a share, and names it by its expense', () => {
    expect(isShare(share)).toBe(true);
    expect(isShare({ type: 'carried', share_of: null })).toBe(false);
    expect(sharesOf([share, { ...share, id: 's2', voided_at: 'now' }], 'x1')).toHaveLength(1);
    expect(entryHeadline(share, { party: 'Egmore' })).toBe('Egmore · share of Electricity');
    expect(entrySubline(share, new Map())).not.toContain('Share of');
    expect(describeAccessError('KITCHEN_SHARE_ENTRY')).toContain('share of an expense');
  });
});
