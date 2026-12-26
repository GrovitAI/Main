import { buildBillLines, printerService, type BillLayoutInput } from '@/lib/printer/printer-service';
import { Platform } from 'react-native';
import { forgetAgent } from '@/lib/printer/print-agent-service';
import { fetchPrintersCached } from '@/lib/pos/printer-db-service';

jest.mock('@/lib/pos/tenant-context', () => ({ getTenantContext: () => ({ tenant_id: 'tenant', branch_id: 'branch' }) }));
jest.mock('@/lib/pos/pos-settings-service', () => ({ getBranchTaxPercentage: async () => 0 }));
jest.mock('@/lib/pos/api-client', () => ({ apiFetch: jest.fn() }));
jest.mock('@/lib/pos/printer-db-service', () => ({ fetchPrintersCached: jest.fn() }));
jest.mock('@/lib/pos/supabase', () => ({ supabase: {} }));

const velachery = { phone: '8157887722', gstin: null, address: 'Sankaran Avenue\n109\nVelachery Bypass Rd\nVelachery\nChennai 600042' };
const printedAt = new Date(2026, 9, 29, 2, 6);

/** The bill as it reads on paper: printer commands and the badge's mark taken out. */
function paper(input: Partial<BillLayoutInput>): string[] {
  const text = buildBillLines({ width: 48, branch: velachery, orderName: 'Order #3363', invoiceNumber: 'VL-3309', items: [], totalAmount: 0, printedAt, ...input }).join('');
  return text.replace(/\x1B[Ea]./g, '').replace('', '[badge]').split('\n').filter((l, i, all) => i < all.length - 1 || l !== '');
}

// Task 311: the client asked for bills that use less roll paper.
describe('the compact bill', () => {
  const plain = paper({ items: [{ product_name: '3 In 1 Salankatia', qty: 2, price: 349 }], totalAmount: 698, kots: [{ kot_number: 5564 }] });

  it('puts the address on two lines and the bill details on shared lines', () => {
    expect(plain.slice(0, 6)).toEqual([
      '[badge]',
      'LE LABAN',
      '   Sankaran Avenue, 109, Velachery Bypass Rd,',
      '           Velachery, Chennai 600042',
      '                 PH: 8157887722',
      '-'.repeat(48),
    ]);
    expect(plain).toContain('Bill No: VL-3309                  29/10/26 02:06');
    expect(plain).toContain('Token: Order #3363                     KOT: 5564');
    expect(plain.join('\n')).not.toMatch(/Cashier|^\s*$/m);
  });

  it('prints an item on one line, and the total with its quantity when nothing adjusts it', () => {
    expect(plain).toContain('3 In 1 Salankatia           2   349.00    698.00');
    expect(plain).toContain('Grand Total (Qty 2)                   Rs. 698.00');
    expect(plain.join('\n')).not.toContain('Sub Total');
    expect(plain.length).toBeLessThanOrEqual(17);
  });

  it('shows Sub Total, discount, GST and round-off when they apply', () => {
    const taxed = paper({ items: [{ product_name: 'Fazea', qty: 3, price: 99.5 }], totalAmount: 298.5, discountAmount: 10, discountType: 'fixed', taxPercentage: 5 });
    expect(taxed).toContain('Total Qty: 3                Sub Total Rs. 298.50');
    expect(taxed).toContain('Discount                              -Rs. 10.00');
    expect(taxed).toContain('CGST (2.5%)                             Rs. 7.21');
    expect(taxed).toContain('Grand Total                           Rs. 303.00');
  });

  it('wraps a long item name above its figures, and keeps the two-line items on 58 mm paper', () => {
    const long = paper({ items: [{ product_name: 'Milo Cheese Bomb with Extra Nutella Drizzle', qty: 1, price: 192 }], totalAmount: 192 });
    expect(long).toContain('Milo Cheese Bomb with');
    expect(long).toContain('Extra Nutella Drizzle       1   192.00    192.00');
    const narrow = buildBillLines({ width: 32, branch: velachery, orderName: 'T1', invoiceNumber: 'VL-1', items: [{ product_name: 'Fazea', qty: 2, price: 140 }], totalAmount: 280, printedAt }).join('');
    expect(narrow).toContain('Fazea\n  2 x 140.00              280.00\n');
  });
});

// Task 375: PrintNode is gone, so a saved printer prints through the agent on this computer.
const jobs: string[] = [];
let agentRefuses = false;
beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'web');
  Object.defineProperty(global.navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', configurable: true });
  forgetAgent();
  jobs.length = 0;
  agentRefuses = false;
  global.fetch = jest.fn(async (url: string, init?: { body?: string }) => {
    if (String(url).endsWith('/print')) {
      if (agentRefuses) return { ok: false, json: async () => ({ error: 'The printer or spooler refused the job.' }) };
      jobs.push(String((JSON.parse(String(init?.body)) as { content: string }).content));
      return { ok: true, json: async () => ({ success: true }) };
    }
    return { ok: true, json: async () => (String(url).endsWith('/printers') ? [{ name: 'Bill', state: 'online' }] : { status: 'ok' }) };
  }) as unknown as typeof fetch;
});
afterEach(() => { jest.restoreAllMocks(); });

// Task 320: a reprint is the same compact bill as the first print, with how it was paid.
describe('reprinting a bill', () => {
  it('adds the payment under the total', () => {
    const paid = paper({ items: [{ product_name: 'Fazea', qty: 1, price: 140 }], totalAmount: 140, paymentMethod: 'upi' });
    expect(paid).toContain('Payment                                      UPI');
    expect(paid.indexOf('Payment                                      UPI')).toBe(paid.findIndex((l) => l.startsWith('Grand Total')) + 1);
  });

  it('sends the first print and the reprint to the printer in the same layout, and says whether it went', async () => {
    jest.useFakeTimers({ now: printedAt, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const printer = { id: 'p1', name: 'Bill', connection: 'printnode', ip_address: '7', paper_width: '80mm', is_active: true, printer_role: 'bill', is_default: true };
    jest.mocked(fetchPrintersCached).mockResolvedValue({ data: [printer], error: null, cached: false } as never);
    const items = [{ product_name: 'Fazea', qty: 2, price: 140 }];
    await printerService.printBill('T7', 'VL-9', items, 280, false, null, [], 0, null, 0, { name: 'Asha', phone: null });
    const result = await printerService.reprintBill({ orderName: 'T7', invoiceNumber: 'VL-9', items, totalAmount: 280, kots: [], customer: { name: 'Asha', phone: null } });
    expect(result).toEqual({ success: true });
    expect(jobs).toHaveLength(2);
    expect(jobs[1]).toBe(jobs[0]);
    agentRefuses = true;
    expect((await printerService.reprintBill({ orderName: 'T7', invoiceNumber: 'VL-9', items, totalAmount: 280 })).success).toBe(false);
    jest.useRealTimers();
  });
});

// Task 333: an order that came from a table's QR code says which table on its bill.
describe('the table on a bill', () => {
  it('prints under the bill number when the order has one, and nothing when it has not', () => {
    const items = [{ product_name: 'Cheese bomb', qty: 1, price: 182 }];
    const withTable = paper({ items, totalAmount: 182, customer: { name: null, phone: null, table: '4' } });
    expect(withTable).toContain('Table: 4');
    expect(paper({ items, totalAmount: 182, customer: { name: 'Asha', phone: null, table: null } }).join('\n')).not.toContain('Table:');
    expect(paper({ items, totalAmount: 182 }).join('\n')).not.toContain('Table:');
  });

  it('comes before the customer line', () => {
    const lines = paper({ items: [], totalAmount: 0, customer: { name: 'Asha', phone: null, table: 'Terrace 2' } });
    expect(lines.indexOf('Table: Terrace 2')).toBeGreaterThan(0);
    expect(lines.indexOf('Table: Terrace 2')).toBeLessThan(lines.indexOf('Customer: Asha'));
  });
});
