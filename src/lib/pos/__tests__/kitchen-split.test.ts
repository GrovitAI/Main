import { isShare, kitchenKeeps, shareTotal, sharesOf, splitLabel, typedShares } from '@/lib/pos/kitchen-split-utils';
import { describeAccessError, entryHeadline, entrySubline } from '@/lib/pos/kitchen-utils';
import type { KitchenEntry } from '@/lib/pos/kitchen-types';

const share = { id: 's1', type: 'carried', share_of: 'x1', voided_at: null, note: 'Share of Electricity', amount: 3000, party_id: 'b1', lines: [] } as unknown as KitchenEntry;

describe('splitting an expense (task 352)', () => {
  it('takes only the boxes holding an amount', () => {
    expect(typedShares({ a: '3000', b: '', c: '0', d: '2500.50' })).toEqual([{ party_id: 'a', amount: 3000 }, { party_id: 'd', amount: 2500.5 }]);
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
