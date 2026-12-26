import { printerService } from '@/lib/printer/printer-service';
import { billLogoForPrint } from '@/lib/printer/bill-logo';
import { Platform } from 'react-native';
import { forgetAgent } from '@/lib/printer/print-agent-service';

jest.mock('@/lib/pos/tenant-context', () => ({ getTenantContext: () => ({ tenant_id: 'tenant', branch_id: 'branch' }) }));
jest.mock('@/lib/pos/pos-settings-service', () => ({ getBranchTaxPercentage: async () => 0 }));
jest.mock('@/lib/pos/api-client', () => ({ apiFetch: jest.fn() }));
jest.mock('@/lib/pos/printer-db-service', () => ({
  fetchPrintersCached: async () => ({ data: [{ id: 'p1', name: 'Bill', is_active: true, is_default: true, printer_role: 'bill', connection: 'printnode', ip_address: '42', port: 9100, paper_width: '80mm' }], error: null, cached: false }),
}));
jest.mock('@/lib/pos/supabase', () => {
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: { phone: '90309 13610', gstin: null, address: 'Kolathur' }, error: null }) };
  return { supabase: { from: () => chain } };
});

// Task 375: PrintNode is gone, so a saved printer prints through the agent on this computer.
const jobs: string[] = [];
beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'web');
  Object.defineProperty(global.navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', configurable: true });
  forgetAgent();
  jobs.length = 0;
  global.fetch = jest.fn(async (url: string, init?: { body?: string }) => {
    if (String(url).endsWith('/print')) {
      jobs.push(String((JSON.parse(String(init?.body)) as { content: string }).content));
      return { ok: true, json: async () => ({ success: true }) };
    }
    return { ok: true, json: async () => (String(url).endsWith('/printers') ? [{ name: 'Bill', state: 'online' }] : { status: 'ok' }) };
  }) as unknown as typeof fetch;
});
afterEach(() => { jest.restoreAllMocks(); });

// Task 287: the badge prints with every bill, its bytes untouched by the text encoding.
test('a bill carries the logo as an ESC/POS raster picture, byte for byte', async () => {
  await printerService.printBill('T1', 'KLT-0001', [{ product_name: 'Mousse café', qty: 2, price: 150 }], 300);
  expect(jobs).toHaveLength(1);
  const bytes = Buffer.from(jobs[0], 'base64');
  // Task 311: the badge prints at three quarters (192 x 120 dots).
  const logo = billLogoForPrint();
  expect([logo.widthDots, logo.heightDots]).toEqual([192, 120]);
  const header = Buffer.from([0x1d, 0x76, 0x30, 0x00, logo.widthDots / 8, 0, logo.heightDots, 0]);
  const at = bytes.indexOf(header);
  expect(at).toBeGreaterThan(0);
  const picture = Buffer.from(logo.bytes);
  expect(bytes.subarray(at + header.length, at + header.length + picture.length).equals(picture)).toBe(true);
  // The old request for a logo kept in the printer's memory is gone, and the text still reads.
  expect(bytes.includes(Buffer.from([0x1c, 0x70, 0x01, 0x00]))).toBe(false);
  expect(bytes.includes(Buffer.from('Mousse café', 'utf8'))).toBe(true);
});

// Task 288: the optional customer prints under the bill details, and nothing when left out
// (task 311: name and number share a line when they fit).
test('a bill prints the customer name and number only when given', async () => {
  const bill = async (customer?: { name: string | null; phone: string | null }): Promise<string> => {
    jobs.length = 0;
    await printerService.printBill('T2', 'KLT-0002', [{ product_name: 'Laban', qty: 1, price: 90 }], 90, false, null, undefined, 0, null, 0, customer);
    return Buffer.from(jobs[0], 'base64').toString('latin1');
  };
  const withCustomer = await bill({ name: 'Ravi Kumar', phone: '9876543210' });
  expect(withCustomer).toMatch(/Customer: Ravi Kumar +Ph: 9876543210\n/);
  const nameOnly = await bill({ name: 'Ravi', phone: null });
  expect(nameOnly).toContain('Customer: Ravi\n');
  expect(nameOnly).not.toContain('Ph:');
  const none = await bill();
  expect(none).not.toContain('Customer:');
});
