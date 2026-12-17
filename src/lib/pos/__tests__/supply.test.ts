import { anyShort, applyRequestChange, changedNote, changedSinceAsked, fitToStock, isPreparing, parseSupplyList, parseSupplyRequest, requestChanges, requestOfDelivery, requestRef, reviewLines, sendFromRequest, supplyLines, supplySummary, supplyTime, typedQuantity } from '@/lib/pos/supply-utils';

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

  it('reads a request through in the item order of the kitchen, with each quantity and unit (task 371)', () => {
    const items = [{ id: 'a', name: 'Fresh cream', unit: 'L' }, { id: 'b', name: 'Fazea base', unit: 'pcs' }, { id: 'c', name: 'Milk', unit: 'L' }];
    expect(reviewLines(items, [{ itemId: 'b', qty: 40 }, { itemId: 'a', qty: 2.5 }])).toEqual([
      { name: 'Fresh cream', value: '2.5 L' },
      { name: 'Fazea base', value: '40 pcs' },
    ]);
    expect(reviewLines(items, [])).toEqual([]);
  });

  it('names a request by its number, and finds the request a delivery was sent for (task 372)', () => {
    const numbered = parseSupplyRequest({ ...row, request_no: 24 });
    expect(numbered.requestNo).toBe(24);
    expect(requestRef(numbered)).toBe('#24');
    expect(parseSupplyRequest(row).requestNo).toBeNull();
    expect(requestRef(parseSupplyRequest(row))).toBe('');
    expect(requestRef(null)).toBe('');
    const sent = [{ delivery: { entryId: 'e1' } }, { delivery: null }, { delivery: { entryId: 'e2' } }] as unknown as Parameters<typeof requestOfDelivery>[0];
    expect(requestOfDelivery(sent, 'e2')).toBe(sent[2]);
    expect(requestOfDelivery(sent, 'nope')).toBeUndefined();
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

  it('knows a request the kitchen has taken on, and one changed before it did (task 359)', () => {
    const plain = parseSupplyRequest({ ...row, updated_at: row.created_at });
    expect([isPreparing(plain), changedSinceAsked(plain)]).toEqual([false, null]);
    const changed = parseSupplyRequest({ ...row, updated_at: '2026-12-03T20:35:00Z' });
    expect(changedSinceAsked(changed)).toBe('2026-12-03T20:35:00Z');
    const accepted = parseSupplyRequest({ ...row, updated_at: '2026-12-03T20:35:00Z', accepted_at: '2026-12-03T21:00:00Z', accepted_by: 'Head chef' });
    expect([isPreparing(accepted), accepted.acceptedBy, changedSinceAsked(accepted)]).toEqual([true, 'Head chef', null]);
    expect(isPreparing({ status: 'sent', acceptedAt: '2026-12-03T21:00:00Z' })).toBe(false);
  });

  it('says what changed and moves only that on the slip (task 359)', () => {
    const line = (itemId: string, qty: number) => ({ itemId, name: itemId, unit: 'kg', qty });
    const before = { lines: [line('base', 40), line('cream', 8), line('rice', 2)] };
    const now = { lines: [line('base', 60), line('cream', 8), line('sauce', 1)] };
    expect(requestChanges(before, now).map((c) => [c.itemId, c.before, c.now])).toEqual([['base', 40, 60], ['rice', 2, null], ['sauce', null, 1]]);
    // The kitchen had lowered cream, typed its own rate and added an item of its own.
    const lines = { base: { qty: 40, price: 5 }, cream: { qty: 6, price: 7 }, rice: { qty: 2, price: 1 }, own: { qty: 3, price: 9 } };
    const from = { partyId: 'p', missing: [], order: ['base', 'cream', 'sauce'], asked: { base: 60, cream: 8, sauce: 1 }, lines: { base: { qty: 60, price: 4 }, cream: { qty: 8, price: 4 }, sauce: { qty: 1, price: 4 } } };
    const next = applyRequestChange(lines, ['base', 'cream', 'rice', 'own'], { base: 40, cream: 8, rice: 2 }, from);
    expect(next.lines).toEqual({ base: { qty: 60, price: 5 }, cream: { qty: 6, price: 7 }, sauce: { qty: 1, price: 4 }, own: { qty: 3, price: 9 } });
    expect(next.order).toEqual(['base', 'cream', 'own', 'sauce']);
  });

  it('says why a delivery to check is not the one first sent (task 359)', () => {
    expect(changedNote({ status: 'unchecked', changedAt: null, recheck: false })).toBeNull();
    expect(changedNote({ status: 'unchecked', changedAt: '2026-12-03T06:45:00Z', recheck: false })).toBe(`Changed by kitchen ${supplyTime('2026-12-03T06:45:00Z')}`);
    expect(changedNote({ status: 'unchecked', changedAt: '2026-12-03T06:45:00Z', recheck: true })).toBe('Changed after you checked');
    expect(changedNote({ status: 'matched', changedAt: '2026-12-03T06:45:00Z', recheck: true })).toBeNull();
  });
});
