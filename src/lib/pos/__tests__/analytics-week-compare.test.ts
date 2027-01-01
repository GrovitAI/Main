import { alignedDays, compareLabel, previousFilters } from '@/components/analytics/AnalyticsStatement';
import type { AnalyticsDashboard } from '@/lib/analytics/analytics-service';

// The statement file draws icons; the helpers under test do not need them.
jest.mock('lucide-react-native', () => new Proxy({ __esModule: true }, { get: (target, key) => (key in target ? target[key as keyof typeof target] : () => null) }));
jest.mock('@/lib/pos/supabase', () => ({ supabase: { from: jest.fn(), rpc: jest.fn() } }));
jest.mock('@/lib/pos/tenant-context', () => ({ getTenantContext: jest.fn() }));

// 2026-12-15 is a Tuesday.
describe('one day compares with the same weekday last week (task 368)', () => {
  it('moves a single day back seven days, keeping branch and hours', () => {
    expect(previousFilters({ startDate: '2026-12-15', endDate: '2026-12-15', branchId: 'b1', startTime: '18:00', endTime: '02:00' }))
      .toEqual({ startDate: '2026-12-08', endDate: '2026-12-08', branchId: 'b1', startTime: '18:00', endTime: '02:00' });
  });

  it('does the same on the 1st, not last month, and across a month end', () => {
    expect(previousFilters({ startDate: '2026-12-01', endDate: '2026-12-01' })).toMatchObject({ startDate: '2026-11-24', endDate: '2026-11-24' });
    expect(previousFilters({ startDate: '2026-12-03', endDate: '2026-12-03' })).toMatchObject({ startDate: '2026-11-26', endDate: '2026-11-26' });
  });

  it('leaves longer ranges as they were', () => {
    expect(previousFilters({ startDate: '2026-12-09', endDate: '2026-12-15' })).toMatchObject({ startDate: '2026-12-02', endDate: '2026-12-08' });
    expect(previousFilters({ startDate: '2026-12-01', endDate: '2026-12-12' })).toMatchObject({ startDate: '2026-11-01', endDate: '2026-11-12' });
  });

  it('names the day: last Tuesday (8 Dec)', () => {
    // The label leaves the year off only inside the current year, so the test pins its own date.
    jest.useFakeTimers({ now: new Date(2026, 11, 20) });
    try {
      expect(compareLabel(previousFilters({ startDate: '2026-12-09', endDate: '2026-12-15' }))).toBe('2–8 Dec');
    } finally {
      jest.useRealTimers();
    }
    expect(compareLabel(previousFilters({ startDate: '2026-12-15', endDate: '2026-12-15' }))).toBe('last Tuesday (8 Dec)');
    expect(compareLabel(null)).toBeNull();
  });

  it('pairs the day with last week in the chart points', () => {
    const empty = { kpis: {}, salesByHour: [], paymentSplit: [], itemPerformance: [] };
    const now = { ...empty, salesByDay: [{ label: '15 Dec', sales: 900, orders: 9 }] } as unknown as AnalyticsDashboard;
    const before = { ...empty, salesByDay: [{ label: '08 Dec', sales: 600, orders: 6 }] } as unknown as AnalyticsDashboard;
    expect(alignedDays(now, before, { startDate: '2026-12-15', endDate: '2026-12-15' })).toEqual([
      { label: '15 Dec', sales: 900, orders: 9, previousSales: 600, previousLabel: '08 Dec' },
    ]);
  });
});
