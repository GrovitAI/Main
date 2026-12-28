import { cancelledNote, cancelSettledBill } from '@/lib/pos/bill-cancel-service';
import { supabase } from '@/lib/pos/supabase';

jest.mock('@/lib/pos/supabase', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('@/lib/pos/supabase-debug', () => ({ logSupabaseError: jest.fn() }));
jest.mock('@/lib/pos/tenant-context', () => ({
  getTenantContext: () => ({ tenant_id: 't-1', branch_id: 'b-1' }),
  requireBranchContext: (c: { branch_id: string }) => c.branch_id,
}));

const rpc = supabase.rpc as unknown as jest.Mock;
beforeEach(() => rpc.mockReset());

describe('cancelSettledBill', () => {
  it('needs a reason and never reaches the database without one', async () => {
    expect((await cancelSettledBill('bill-1', '  ')).error).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
  });
  it('sends the tenant, the branch, the bill and the reason', async () => {
    rpc.mockResolvedValue({ data: { success: true, data: { invoiceNumber: 'EGM-2511' } }, error: null });
    expect((await cancelSettledBill('bill-1', ' Entered twice ')).data).toEqual({ invoiceNumber: 'EGM-2511' });
    expect(rpc).toHaveBeenCalledWith('cancel_settled_bill', { p_tenant_id: 't-1', p_branch_id: 'b-1', p_bill_id: 'bill-1', p_reason: 'Entered twice' });
  });
  it('turns a refusal into a plain message and never shows the raw error', async () => {
    rpc.mockResolvedValue({ data: { success: false, errorCode: 'NOT_OWNER' }, error: null });
    expect((await cancelSettledBill('bill-1', 'Entered twice')).error).toBe('Only the owner can cancel a settled bill.');
    rpc.mockResolvedValue({ data: null, error: { message: 'relation x does not exist' } });
    expect((await cancelSettledBill('bill-1', 'Entered twice')).error).toBe('Unable to cancel the bill.');
  });
});

describe('cancelledNote', () => {
  it('says who, when and why', () => {
    expect(cancelledNote('Owner', '2026-12-28T10:42:00Z', 'Entered twice')).toBe('Cancelled by Owner on 28 Dec 2026, 4:12 pm: Entered twice');
  });
  it('is empty for a bill nobody cancelled with details', () => {
    expect(cancelledNote(null, null, null)).toBeNull();
  });
});
