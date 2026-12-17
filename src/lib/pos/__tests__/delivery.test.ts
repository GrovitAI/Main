import { deliveryLines, deliverySummary, differenceText, owesText, parseDelivery, readReceived, sentLines, startReceived } from '@/lib/pos/delivery-utils';
import { parseSupplyRequest } from '@/lib/pos/supply-utils';

const row = {
  entry_id: 'e1', check_id: null, outlet_id: 'b1', outlet_name: 'Kolathur', entry_date: '2026-12-05', sent_at: '2026-12-04T20:00:00Z', from_request: true,
  status: 'unchecked', reason: null, checked_by: null, checked_at: null, decided_by: null, decided_at: null, change_paise: null,
  lines: [
    { item_id: 'cream', name: 'Fresh cream', unit: 'L', asked: 5, sent: '4.000', received: null },
    { item_id: 'base', name: 'Fazea base', unit: 'pcs', asked: null, sent: 40, received: null },
    { item_id: 'pista', name: 'Pista sauce', unit: 'kg', asked: 1, sent: null, received: null },
  ],
};

describe('delivery checks (task 351)', () => {
  it('reads what the database sends, and refuses what it does not understand', () => {
    const delivery = parseDelivery(row);
    expect(delivery.lines.map((l) => [l.asked, l.sent])).toEqual([[5, 4], [null, 40], [1, null]]);
    expect(delivery.change).toBeNull();
    expect(() => parseDelivery({ ...row, status: 'lost' })).toThrow();
    expect(() => parseDelivery({ ...row, lines: [{ ...row.lines[0], sent: 'many' }] })).toThrow();
  });

  it('receives only what went, starting at the sent figure', () => {
    const delivery = parseDelivery(row);
    expect(sentLines(delivery).map((l) => l.itemId)).toEqual(['cream', 'base']);
    expect(startReceived(delivery)).toEqual({ cream: '4', base: '40' });
    expect(deliverySummary(delivery)).toBe('Fresh cream 4 L, Fazea base 40 pcs');
    // A list card shows each item against its figure, only for what went.
    expect(deliveryLines(delivery)).toEqual([{ name: 'Fresh cream', value: '4 L' }, { name: 'Fazea base', value: '40 pcs' }]);
    expect(readReceived(delivery, { cream: '4.000', base: '40' })).toEqual({ lines: [{ itemId: 'cream', received: 4 }, { itemId: 'base', received: 40 }], blank: null, differs: false });
  });

  it('notices a difference, nothing at all, and a box left empty', () => {
    const delivery = parseDelivery(row);
    expect(readReceived(delivery, { cream: '3', base: '40' }).differs).toBe(true);
    expect(readReceived(delivery, { cream: '0', base: '40' })).toMatchObject({ differs: true, blank: null });
    expect(readReceived(delivery, { cream: '', base: '40' }).blank).toBe('Fresh cream');
  });

  it('says how much it differs, and what that does to the amount owed', () => {
    expect(differenceText(4, 3.7, 'L')).toBe('0.3 L short');
    expect(differenceText(40, 42, 'pcs')).toBe('2 pcs extra');
    expect(differenceText(4, 4, 'L')).toBeNull();
    expect(owesText(-300)).toContain('less');
    expect(owesText(150)).toContain('more');
    expect(owesText(0)).toBeNull();
    expect(owesText(null)).toBeNull();
    expect(parseDelivery({ ...row, change_paise: -30000 }).change).toBe(-300);
  });

  it('comes with the request it answered, and without one before the update', () => {
    const request = { id: 'r1', outlet_id: 'b1', outlet_name: 'Kolathur', status: 'sent', note: null, requested_by: 'Asha', created_at: '2026-12-04T19:00:00Z',
      closed_by: 'Ravi', closed_at: '2026-12-04T20:00:00Z', lines: [{ item_id: 'cream', name: 'Fresh cream', unit: 'L', qty: 5 }] };
    expect(parseSupplyRequest(request).delivery).toBeNull();
    expect(parseSupplyRequest({ ...request, delivery: row }).delivery?.lines).toHaveLength(3);
  });
});
