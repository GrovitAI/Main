import { comparisonCutoff, previousFilters, withClock } from '@/components/analytics/AnalyticsStatement';
import type { AnalyticsFilters } from '@/lib/analytics/analytics-service';

// The statement file draws icons; the helpers under test do not need them.
jest.mock('lucide-react-native', () => new Proxy({ __esModule: true }, { get: (target, key) => (key in target ? target[key as keyof typeof target] : () => null) }));
jest.mock('@/lib/pos/supabase', () => ({ supabase: { from: jest.fn(), rpc: jest.fn() } }));
jest.mock('@/lib/pos/tenant-context', () => ({ getTenantContext: jest.fn() }));

// 15 Dec 2026, 3:10 PM in India.
const NOW = new Date('2026-12-15T09:40:00.000Z');

function cut(shown: AnalyticsFilters, now = NOW) {
  const prev = previousFilters(shown);
  if (!prev) throw new Error('no previous period');
  return comparisonCutoff(shown, prev, now);
}

describe('comparison at the same time of day (task 373)', () => {
  it('cuts last week at the next half hour while today is running', () => {
    expect(cut({ startDate: '2026-12-15', endDate: '2026-12-15' })).toEqual({ until: '2026-12-08T10:00:00.000Z', clock: '3:30 PM' });
  });

  it('cuts the last day of a longer period that ends today', () => {
    expect(cut({ startDate: '2026-12-09', endDate: '2026-12-15' })?.until).toBe('2026-12-08T10:00:00.000Z');
    expect(cut({ startDate: '2026-12-01', endDate: '2026-12-15' })?.until).toBe('2026-11-15T10:00:00.000Z');
  });

  it('keeps a finished period whole', () => {
    expect(cut({ startDate: '2026-12-14', endDate: '2026-12-14' })).toBeNull();
  });

  it('keeps a clamped month end whole', () => {
    expect(cut({ startDate: '2027-03-01', endDate: '2027-03-31' }, new Date('2027-03-31T09:40:00.000Z'))).toBeNull();
  });

  it('names the time', () => {
    expect(withClock('last Tuesday (8 Dec)', '3:30 PM')).toBe('last Tuesday (8 Dec) by 3:30 PM');
    expect(withClock('1–8 Dec', null)).toBe('1–8 Dec');
  });
});
