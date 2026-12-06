import { anyShort, fitToStock, parseSupplyList, parseSupplyRequest, sendFromRequest, supplyLines, supplySummary, supplyTime, typedQuantity } from '@/lib/pos/supply-utils';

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

  it('fits the slip to what the kitchen has, and back to what was asked (task 356)', () => {
    const items = new Map([['cream', { stock: 3.5, unit: 'kg' }], ['base', { stock: 12.9, unit: 'pcs' }], ['sauce', { stock: -2, unit: 'kg' }], ['rice', { stock: 40, unit: 'kg' }]]);
    const asked = { cream: 5, base: 40, sauce: 1, rice: 6 };
    const lines = { cream: { qty: 5, price: 1 }, base: { qty: 40, price: 1 }, sauce: { qty: 1, price: 1 }, rice: { qty: 6, price: 1 }, extra: { qty: 2, price: 1 } };
    expect(anyShort(asked, items)).toBe(true);
    expect(anyShort({ rice: 6 }, items)).toBe(false);
    const fit = fitToStock(lines, asked, items, true);
    expect(Object.fromEntries(Object.entries(fit).map(([id, l]) => [id, l.qty]))).toEqual({ cream: 3.5, base: 12, sauce: 0, rice: 6, extra: 2 });
    expect(fitToStock(fit, asked, items, false)).toEqual(lines);
    expect(fitToStock({ base: lines.base }, asked, items, true)).toEqual({ base: { qty: 12, price: 1 } });
  });
});
