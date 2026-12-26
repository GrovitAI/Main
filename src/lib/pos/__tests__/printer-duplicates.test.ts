import { nameInUse } from '@/lib/pos/printer-db-service';

jest.mock('@/lib/pos/supabase', () => ({ supabase: {} }));
jest.mock('@/lib/pos/tenant-context', () => ({ getTenantContext: () => ({ tenant_id: 't', branch_id: 'b' }) }));

describe('printers are not used twice under one name (task 375)', () => {
  it('will not switch on a printer when another in use has the same name', () => {
    const rows = [{ id: 'a', name: 'RETSOL RTP-81', is_active: true }, { id: 'b', name: 'Other', is_active: true }, { id: 'c', name: 'Old', is_active: false }];
    expect(nameInUse('retsol rtp-81 ', 'z', rows)).toBe(true);
    expect(nameInUse('RETSOL RTP-81', 'a', rows)).toBe(false);
    expect(nameInUse('Old', 'c', rows)).toBe(false);
  });
});
