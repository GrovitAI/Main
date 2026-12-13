import { fetchAnalyticsDashboard } from '@/lib/analytics/analytics-service';
import { inTimeWindow, isClockTime } from '@/lib/pos/reporting-utils';
import { supabase } from '@/lib/pos/supabase';
import { getTenantContext } from '@/lib/pos/tenant-context';

jest.mock('@/lib/pos/supabase', () => ({ supabase: { from: jest.fn(), rpc: jest.fn() } }));
jest.mock('@/lib/pos/tenant-context', () => ({ getTenantContext: jest.fn() }));

// IST is five and a half hours ahead of UTC.
const at = (ist: string): string => new Date(`2026-10-01T${ist}:00+05:30`).toISOString();

describe('the Analytics time of day filter (task 367)', () => {
  it('takes the start and leaves out the end', () => {
    expect(inTimeWindow(at('11:00'), '11:00', '16:00')).toBe(true);
    expect(inTimeWindow(at('15:59'), '11:00', '16:00')).toBe(true);
    expect(inTimeWindow(at('16:00'), '11:00', '16:00')).toBe(false);
    expect(inTimeWindow(at('10:59'), '11:00', '16:00')).toBe(false);
  });

  it('runs past midnight when the end is earlier than the start', () => {
    expect(inTimeWindow(at('23:30'), '18:00', '02:00')).toBe(true);
    expect(inTimeWindow(at('01:59'), '18:00', '02:00')).toBe(true);
    expect(inTimeWindow(at('02:00'), '18:00', '02:00')).toBe(false);
    expect(inTimeWindow(at('12:00'), '18:00', '02:00')).toBe(false);
  });

  it('means all day when both times are the same', () => {
    expect(inTimeWindow(at('04:00'), '09:00', '09:00')).toBe(true);
  });

  it('accepts only finished 24-hour times', () => {
    expect(['9:00', '09:00', '23:59'].every(isClockTime)).toBe(true);
    expect(['', '9', '23:', '23:0', '24:00', '12:60'].some(isClockTime)).toBe(false);
  });

  it('sends the times with every report only when the filter is on', async () => {
    (getTenantContext as jest.Mock).mockReturnValue({ tenant_id: 'tenant-1', branch_id: 'branch-1', canViewAllBranches: false });
    (supabase.rpc as jest.Mock).mockResolvedValue({ data: null, error: null });
    await fetchAnalyticsDashboard({ startDate: '2026-10-01', endDate: '2026-10-01', startTime: '18:00', endTime: '02:00' });
    const sent = (supabase.rpc as jest.Mock).mock.calls.map(([, params]) => params);
    expect(sent).toHaveLength(4);
    for (const params of sent) expect(params).toMatchObject({ p_from_time: '18:00', p_to_time: '02:00' });

    (supabase.rpc as jest.Mock).mockClear();
    await fetchAnalyticsDashboard({ startDate: '2026-10-01', endDate: '2026-10-01' });
    for (const [, params] of (supabase.rpc as jest.Mock).mock.calls) expect(params).not.toHaveProperty('p_from_time');
  });
});
