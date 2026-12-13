import {
  businessDayConfig,
  businessHoursOf,
  dayStartClock,
  dayStartMinutes,
  describeBusinessDay,
  describeBusinessHours,
  getBusinessDate,
  getBusinessDayWindow,
  setBranchHours,
} from '@/lib/pos/reporting-utils';

const andhra = { opens_at: '10:00', closes_at: '01:30' };

afterEach(() => setBranchHours([], null));

describe('a branch with opening and closing times (task 366)', () => {
  it('changes the day halfway through the closed hours', () => {
    expect(dayStartClock(andhra)).toBe('05:45');
    expect(dayStartClock({ opens_at: '11:00', closes_at: '23:00' })).toBe('05:00');
  });

  it('can start the day the evening before when it closes just before midnight and opens at it', () => {
    expect(dayStartMinutes({ opens_at: '00:00', closes_at: '23:00' })).toBe(-30);
    setBranchHours([{ id: 'a', opens_at: '00:00', closes_at: '23:00' }], 'a');
    // 23:40 IST on the 8th already belongs to the 9th.
    expect(getBusinessDate('2026-09-08T18:10:00.000Z')).toBe('2026-09-09');
    expect(getBusinessDayWindow('2026-09-09').startTimestamp).toBe('2026-09-08T18:00:00.000Z');
  });

  it('keeps a late bill on the day and puts early prep on the new one', () => {
    setBranchHours([{ id: 'a', ...andhra }], 'a');
    expect(getBusinessDate('2026-09-07T22:30:00.000Z')).toBe('2026-09-07'); // 04:00 IST on the 8th
    expect(getBusinessDate('2026-09-08T00:15:00.000Z')).toBe('2026-09-08'); // 05:45 IST
  });

  it('uses the signed-in branch unless another is named, and 02:30 where no hours are set', () => {
    setBranchHours([{ id: 'own', opens_at: null, closes_at: null }, { id: 'a', opens_at: '10:00:00', closes_at: '01:30:00' }], 'own');
    expect(businessDayConfig().day_start_minutes).toBe(150);
    expect(businessDayConfig('a').day_start_minutes).toBe(345);
    expect(businessDayConfig(null).day_start_minutes).toBe(150);
    expect(describeBusinessDay()).toBe('new day at 2:30 AM');
    expect(describeBusinessDay('a')).toBe('business day 10:00 AM to 1:30 AM next day');
  });

  it('reads the database time and says when closing is the same day', () => {
    expect(businessHoursOf({ opens_at: '10:00:00', closes_at: '22:00:00' })).toEqual({ opens_at: '10:00', closes_at: '22:00' });
    expect(businessHoursOf({ opens_at: '10:00', closes_at: null })).toBeNull();
    expect(describeBusinessHours({ opens_at: '12:00', closes_at: '22:00' })).toBe('12:00 PM to 10:00 PM');
  });
});
