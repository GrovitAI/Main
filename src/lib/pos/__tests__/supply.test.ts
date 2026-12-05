import { parseSupplyList, parseSupplyRequest, sendFromRequest, supplyLines, supplySummary, supplyTime, typedQuantity } from '@/lib/pos/supply-utils';

const row = {
  id: 'r1', outlet_id: 'b1', outlet_name: 'Velachery', status: 'waiting', note: null, requested_by: 'Asha',
  created_at: '2026-12-03T20:00:00Z', closed_by: null, closed_at: null,
  lines: [{ item_id: 'i1', name: 'Fresh cream', unit: 'kg', qty: '2.500' }, { item_id: 'i2', name: 'Mango mousse', unit: 'pcs', qty: 40 }],
};

describe('supply requests', () => {
  it('reads what the database sends, and refuses what it does not understand', () => {
    const request = parseSupplyRequest(row);
    expect([request.outletName, request.status, request.lines[0]?.qty]).toEqual(['Velachery', 'waiting', 2.5]);
    expect(supplySummary(request)).toContain('Fresh cream 2.5 kg');
    expect(parseSupplyList({ waiting: [row], closed: [] }).waiting).toHaveLength(1);
    expect(() => parseSupplyRequest({ ...row, status: 'lost' })).toThrow();
    expect(() => parseSupplyRequest({ ...row, lines: [{ ...row.lines[0], qty: 0 }] })).toThrow();
  });

  it('shows when it was asked in India time', () => {
    expect(supplyTime(row.created_at)).toContain('4 Dec');
    expect(supplyTime(row.created_at)).toContain('1:30');
  });

  it('keeps a quantity box to a number', () => {
    expect(typedQuantity('2,5')).toBe('2.5');
    expect(typedQuantity('1.2.3456')).toBe('1.234');
    expect(typedQuantity('-4kg')).toBe('4');
    expect(typedQuantity('')).toBe('');
  });

  it('starts the Send slip with what was asked, at set prices, for the branch of the same name', () => {
    const request = parseSupplyRequest({ ...row, lines: [...row.lines, { item_id: 'gone', name: 'Old syrup', unit: 'L', qty: 1 }] });
    const items = new Map([['i1', { sell_price: 300, is_active: true }], ['i2', { sell_price: null, is_active: true }], ['gone', { sell_price: 10, is_active: false }]]);
    const parties = [{ id: 'v', kind: 'vendor', name: 'Velachery', is_active: true }, { id: 'p', kind: 'branch', name: ' velachery ', is_active: true }];
    const from = sendFromRequest(request, items, parties);
    expect(from.partyId).toBe('p');
    expect(from.order).toEqual(['i1', 'i2']);
    expect(from.lines).toEqual({ i1: { qty: 2.5, price: 300 }, i2: { qty: 40, price: null } });
    expect(from.asked).toEqual({ i1: 2.5, i2: 40 });
    expect(from.missing).toEqual(['Old syrup']);
    expect(sendFromRequest(request, items, [{ id: 'x', kind: 'branch', name: 'Egmore', is_active: true }]).partyId).toBeNull();
  });

  it('sends only the boxes with something in them', () => {
    expect(supplyLines({ a: '2', b: '', c: '0', d: '.', e: '0.25' })).toEqual([{ itemId: 'a', qty: 2 }, { itemId: 'e', qty: 0.25 }]);
  });
});
