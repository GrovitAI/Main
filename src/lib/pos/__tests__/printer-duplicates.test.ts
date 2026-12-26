import { newPrintNodePrinters, nameInUse } from '@/lib/pos/printer-db-service';

jest.mock('@/lib/pos/supabase', () => ({ supabase: {} }));
jest.mock('@/lib/pos/tenant-context', () => ({ getTenantContext: () => ({ tenant_id: 't', branch_id: 'b' }) }));

describe('printers are not saved twice (task 375)', () => {
  const saved = [{ name: 'RETSOL RTP-81', ip_address: '1' }];

  it('leaves out a name the branch already has, whatever the capitals', () => {
    expect(newPrintNodePrinters([{ id: 2, name: 'retsol rtp-81 ' }, { id: 3, name: 'Kitchen 80' }], saved).map((p) => p.id)).toEqual([3]);
  });

  it('keeps one of several with the same name, and skips printers that only write a file', () => {
    const found = [{ id: 4, name: 'EPSON TM' }, { id: 5, name: 'EPSON TM' }, { id: 6, name: 'Microsoft Print to PDF' }, { id: 7, name: 'OneNote (Desktop)' }];
    expect(newPrintNodePrinters(found, []).map((p) => p.id)).toEqual([4]);
  });

  it('will not switch on a printer when another in use has the same name', () => {
    const rows = [{ id: 'a', name: 'RETSOL RTP-81', is_active: true }, { id: 'b', name: 'Other', is_active: true }, { id: 'c', name: 'Old', is_active: false }];
    expect(nameInUse('retsol rtp-81', 'z', rows)).toBe(true);
    expect(nameInUse('RETSOL RTP-81', 'a', rows)).toBe(false);
    expect(nameInUse('Old', 'c', rows)).toBe(false);
  });
});
