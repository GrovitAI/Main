import { logBillReprint } from '@/lib/pos/reprint-log-service';
import { supabase } from '@/lib/pos/supabase';

jest.mock('@/lib/pos/supabase', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('@/lib/pos/supabase-debug', () => ({ logSupabaseError: jest.fn() }));
jest.mock('@/lib/pos/tenant-context', () => ({
  getTenantContext: () => ({ tenant_id: 't-1', branch_id: 'b-1' }),
  requireBranchContext: (c: { branch_id: string }) => c.branch_id,
}));

const rpc = supabase.rpc as unknown as jest.Mock;
beforeEach(() => rpc.mockReset());

describe('logBillReprint (task 384)', () => {
  it('records the tenant, the branch, the bill and that it printed', async () => {
    rpc.mockResolvedValue({ error: null });
    await logBillReprint({ referenceType: 'bill', referenceId: 'bill-1', label: 'VL-5324', result: { success: true } });
    expect(rpc).toHaveBeenCalledWith('log_bill_reprint', {
      p_tenant_id: 't-1', p_branch_id: 'b-1', p_reference_type: 'bill', p_reference_id: 'bill-1', p_label: 'VL-5324', p_printed: true, p_error: null,
    });
  });
  it('records a failed print with its reason', async () => {
    rpc.mockResolvedValue({ error: null });
    await logBillReprint({ referenceType: 'order', referenceId: 'order-1', label: 'Table 4', result: { success: false, error: 'Printer Offline' } });
    expect(rpc).toHaveBeenCalledWith('log_bill_reprint', expect.objectContaining({ p_printed: false, p_error: 'Printer Offline' }));
  });
  it('does nothing without a bill to point at', async () => {
    await logBillReprint({ referenceType: 'bill', referenceId: null, label: 'x', result: { success: true } });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('never throws, whatever the database does', async () => {
    rpc.mockRejectedValue(new Error('network down'));
    await expect(logBillReprint({ referenceType: 'bill', referenceId: 'bill-1', label: 'x', result: { success: true } })).resolves.toBeUndefined();
    rpc.mockResolvedValue({ error: { message: 'boom' } });
    await expect(logBillReprint({ referenceType: 'bill', referenceId: 'bill-1', label: 'x', result: { success: true } })).resolves.toBeUndefined();
  });
});
