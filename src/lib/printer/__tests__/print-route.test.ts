import { Platform } from 'react-native';
import { printerService } from '@/lib/printer/printer-service';
import { forgetAgent, localPrinterName, type AgentPrinter, type RoutedPrinter } from '@/lib/printer/print-agent-service';
import { apiFetch } from '@/lib/pos/api-client';

jest.mock('@/lib/pos/tenant-context', () => ({ getTenantContext: () => ({ tenant_id: 'tenant', branch_id: 'branch' }) }));
jest.mock('@/lib/pos/pos-settings-service', () => ({ getBranchTaxPercentage: async () => 0 }));
jest.mock('@/lib/pos/api-client', () => ({ apiFetch: jest.fn(async () => ({ data: { success: true }, error: null })) }));
jest.mock('@/lib/pos/printer-db-service', () => ({
  fetchPrintersCached: async () => ({ data: [{ id: 'p1', name: 'EPSON TM-T82', is_active: true, is_default: true, printer_role: 'bill', connection: 'printnode', ip_address: '42', port: 9100, paper_width: '80mm' }], error: null, cached: false }),
}));
jest.mock('@/lib/pos/supabase', () => {
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: null, error: null }) };
  return { supabase: { from: () => chain } };
});

const row = (over: Partial<RoutedPrinter> = {}): RoutedPrinter => ({ name: 'EPSON TM-T82', connection: 'printnode', ip_address: '42', is_active: true, ...over });
const ready: AgentPrinter[] = [{ name: 'EPSON TM-T82', state: 'online' }];

describe('which printers print on this computer', () => {
  test('a PrintNode printer that is also on this computer, whatever the capitals', () => {
    expect(localPrinterName(row({ name: 'epson tm-t82' }), [row()], ready)).toBe('EPSON TM-T82');
  });

  test('not without the agent, and not when the printer is on another computer', () => {
    expect(localPrinterName(row(), [row()], null)).toBeNull();
    expect(localPrinterName(row({ name: 'Kitchen 80' }), [], ready)).toBeNull();
  });

  test('not when this computer says the printer is off', () => {
    expect(localPrinterName(row(), [row()], [{ name: 'EPSON TM-T82', state: 'offline' }])).toBeNull();
  });

  test('not when two printers in use share the name, since only PrintNode can tell them apart', () => {
    expect(localPrinterName(row(), [row(), row({ ip_address: '43' })], ready)).toBeNull();
    // One that is switched off does not count.
    expect(localPrinterName(row(), [row(), row({ ip_address: '43', is_active: false })], ready)).toBe('EPSON TM-T82');
  });

  test('an agent printer is found by the Windows name it was saved with', () => {
    expect(localPrinterName(row({ connection: 'agent', name: 'Counter', ip_address: 'EPSON TM-T82' }), [], ready)).toBe('EPSON TM-T82');
  });

  test('a network printer is left as it was', () => {
    expect(localPrinterName(row({ connection: 'network' }), [], ready)).toBeNull();
  });
});

type Reply = { ok: boolean; body: unknown } | 'refused';

/** Stands in for the print agent; `print` is how it answers a job. */
function agent(print: Reply | null): jest.Mock {
  const mock = jest.fn(async (url: string) => {
    if (print === null) throw new TypeError('Failed to fetch');
    const reply: Reply = url.endsWith('/health') ? { ok: true, body: { status: 'ok' } } : url.endsWith('/printers') ? { ok: true, body: ready } : print;
    if (reply === 'refused') throw new TypeError('Failed to fetch');
    return { ok: reply.ok, json: async () => reply.body };
  });
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

const jobsToAgent = (mock: jest.Mock) => mock.mock.calls.filter(([url]) => String(url).endsWith('/print'));
const jobsToPrintNode = () => (apiFetch as jest.Mock).mock.calls.filter(([path]) => path === '/api/printjobs');
const bill = () => printerService.reprintBill({ orderName: 'T1', invoiceNumber: 'KLT-0001', items: [{ product_name: 'Laban', qty: 1, price: 90 }], totalAmount: 90 });

describe('printing a bill', () => {
  const realFetch = global.fetch;
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'web');
    Object.defineProperty(global.navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', configurable: true });
    (apiFetch as jest.Mock).mockClear();
    forgetAgent();
  });
  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  test('goes through the agent when it is running and has the printer, and not through PrintNode too', async () => {
    const mock = agent({ ok: true, body: { success: true } });
    await expect(bill()).resolves.toEqual({ success: true });
    expect(jobsToAgent(mock)).toHaveLength(1);
    expect(JSON.parse(String(jobsToAgent(mock)[0][1].body))).toMatchObject({ printerName: 'EPSON TM-T82', contentType: 'raw_base64' });
    expect(jobsToPrintNode()).toHaveLength(0);
  });

  test('goes through PrintNode when there is no agent', async () => {
    agent(null);
    await expect(bill()).resolves.toEqual({ success: true });
    expect(jobsToPrintNode()).toHaveLength(1);
  });

  test('goes through PrintNode when the agent cannot print it', async () => {
    const mock = agent({ ok: false, body: { error: 'The printer or spooler refused the job.' } });
    await expect(bill()).resolves.toEqual({ success: true });
    expect(jobsToAgent(mock)).toHaveLength(1);
    expect(jobsToPrintNode()).toHaveLength(1);
  });

  test('is not sent again when the agent cannot say whether it printed', async () => {
    agent({ ok: false, body: { error: 'The spooler did not answer within 30s.' } });
    await expect(bill()).resolves.toMatchObject({ success: false });
    expect(jobsToPrintNode()).toHaveLength(0);
  });

  test('never looks for the agent on a phone', async () => {
    Object.defineProperty(global.navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 14)', configurable: true });
    const mock = agent({ ok: true, body: { success: true } });
    await expect(bill()).resolves.toEqual({ success: true });
    expect(mock).not.toHaveBeenCalled();
    expect(jobsToPrintNode()).toHaveLength(1);
  });
});
