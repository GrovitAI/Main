import { supabase } from './supabase';
import { logSupabaseError } from './supabase-debug';
import { getTenantContext, requireBranchContext } from './tenant-context';

/**
 * Task 384: a bill reprint is recorded (log_bill_reprint): who, when, which bill and whether it printed.
 * It is a record only. It never throws and the reprint never waits on it, so a failure here changes nothing.
 */
export interface ReprintLogInput {
  /** 'bill' for a settled bill from Orders, 'order' for a bill reprinted before it is settled. */
  referenceType: 'bill' | 'order';
  referenceId: string | null | undefined;
  /** The invoice number, or the order's name when it has none yet. */
  label: string | null | undefined;
  result: { success: boolean; error?: string };
}

export async function logBillReprint(input: ReprintLogInput): Promise<void> {
  if (!input.referenceId) return;
  try {
    const context = getTenantContext();
    const branchId = requireBranchContext(context);
    const { error } = await supabase.rpc('log_bill_reprint', {
      p_tenant_id: context.tenant_id,
      p_branch_id: branchId,
      p_reference_type: input.referenceType,
      p_reference_id: input.referenceId,
      p_label: input.label ?? '',
      p_printed: input.result.success,
      p_error: input.result.success ? null : input.result.error ?? null,
    });
    if (error) logSupabaseError('logBillReprint', error);
  } catch {
    // A record that could not be written never stops or changes a reprint.
  }
}
