import { supabase } from './supabase';
import { logSupabaseError } from './supabase-debug';
import { getTenantContext, requireBranchContext } from './tenant-context';
import type { ServiceResult } from './settlement-service';

/**
 * Task 377: an owner cancels a bill that has already been settled. The database does the work
 * (cancel_settled_bill): it checks the signed-in person is an owner, needs a reason, keeps the bill
 * with who, when and why, and writes an audit row. The bill is never deleted.
 */
export const CANCEL_REASON_MIN = 3;

const MESSAGES: Record<string, string> = {
  NOT_OWNER: 'Only the owner can cancel a settled bill.',
  MISSING_REASON: 'Write a reason.',
  BILL_NOT_FOUND: 'Bill not found.',
  ALREADY_CANCELLED: 'This bill is already cancelled.',
  NOT_SETTLED: 'Only a settled bill can be cancelled here.',
};

export async function cancelSettledBill(billId: string, reason: string): Promise<ServiceResult<{ invoiceNumber: string | null }>> {
  const text = reason.trim();
  if (text.length < CANCEL_REASON_MIN) return { data: null, error: MESSAGES.MISSING_REASON ?? 'Write a reason.' };
  try {
    const context = getTenantContext();
    const branchId = requireBranchContext(context);
    const { data, error } = await supabase.rpc('cancel_settled_bill', {
      p_tenant_id: context.tenant_id, p_branch_id: branchId, p_bill_id: billId, p_reason: text,
    });
    if (error) {
      logSupabaseError('cancelSettledBill', error);
      return { data: null, error: 'Unable to cancel the bill.' };
    }
    const result = (data ?? null) as { success?: boolean; errorCode?: string | null; data?: { invoiceNumber?: string | null } } | null;
    if (!result || result.success !== true) {
      return { data: null, error: (result?.errorCode && MESSAGES[result.errorCode]) || 'Unable to cancel the bill.' };
    }
    return { data: { invoiceNumber: result.data?.invoiceNumber ?? null }, error: null };
  } catch {
    return { data: null, error: 'Unable to cancel the bill.' };
  }
}

/** "Cancelled by Owner on 28 Dec 2026, 4:12 PM: reason", for a cancelled bill's detail. */
export function cancelledNote(by: string | null | undefined, at: string | null | undefined, reason: string | null | undefined): string | null {
  if (!by && !at && !reason) return null;
  const when = at ? new Date(at) : null;
  const day = when && !Number.isNaN(when.getTime())
    ? when.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })
    : null;
  const head = ['Cancelled', by ? `by ${by}` : null, day ? `on ${day}` : null].filter(Boolean).join(' ');
  return reason ? `${head}: ${reason}` : head;
}
