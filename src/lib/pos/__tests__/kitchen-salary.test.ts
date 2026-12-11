import { DEFAULT_PAID_LEAVE_DAYS, SALARY_DAY_BASIS, parseSalaryMonth, salaryDays, salaryFigures, salaryPayments, type SalaryPerson } from '../kitchen-salary-utils';

// Task 327: the owner's salary rules.
const person = (over: Partial<SalaryPerson> = {}): SalaryPerson => ({
  rosterId: 'r', name: 'Ravi', jobTitle: 'Cook', isActive: true, monthlySalary: 24000, paidLeaveDays: 2,
  present: 24, halfDay: 2, leave: 3, absent: 2, advances: 2000, paid: 5000, ...over,
});

describe('salary for a month', () => {
  it('uses salary ÷ 30 a day, pays two leave days, halves a half day and takes off advances and payments', () => {
    expect(SALARY_DAY_BASIS).toBe(30);
    expect(DEFAULT_PAID_LEAVE_DAYS).toBe(4);
    const f = salaryFigures(person(), 31);
    expect([f.paidOffs, f.unpaidOffs, f.unmarked, f.unpaidDays, f.payableDays, f.dayRate]).toEqual([2, 1, 0, 4, 27, 800]);
    expect(f.earned).toBe(20800);
    expect(f.due).toBe(13800);
  });

  it('pays the full salary when every day is worked or a paid off, whatever the month length', () => {
    expect(salaryFigures(person({ present: 26, halfDay: 0, leave: 2, absent: 0, advances: 0, paid: 0 }), 28).earned).toBe(24000);
    expect(salaryFigures(person({ present: 29, halfDay: 0, leave: 2, absent: 0, advances: 0, paid: 0 }), 31).earned).toBe(24000);
  });

  it('pays as many leave days as the person has (task 363)', () => {
    const month = { present: 26, halfDay: 0, leave: 5, absent: 0, advances: 0, paid: 0 };
    expect(salaryFigures(person({ ...month, paidLeaveDays: 5 }), 31)).toMatchObject({ paidOffs: 5, unpaidOffs: 0, earned: 24000 });
    expect(salaryFigures(person({ ...month, paidLeaveDays: 4 }), 31)).toMatchObject({ paidOffs: 4, unpaidOffs: 1, earned: 23200 });
    expect(salaryFigures(person({ ...month, paidLeaveDays: 0 }), 31)).toMatchObject({ paidOffs: 0, unpaidOffs: 5, earned: 20000 });
  });

  it('counts days not marked as unpaid, never below nothing, and shows what was paid ahead', () => {
    const f = salaryFigures(person({ present: 5, halfDay: 0, leave: 0, absent: 0, advances: 0, paid: 0 }), 31);
    expect(f.unmarked).toBe(26);
    expect(f.earned).toBe(24000 - 800 * 26);
    expect(salaryFigures(person({ present: 0, halfDay: 0, leave: 0, absent: 31, advances: 1000, paid: 0 }), 31)).toMatchObject({ earned: 0, due: -1000 });
  });

  it('leaves the money out until a salary is set', () => {
    expect(salaryFigures(person({ monthlySalary: null }), 31)).toMatchObject({ earned: null, due: null, payableDays: 27 });
  });

  it('covers a past month whole and this month up to today', () => {
    expect(salaryDays('2026-10-01', '2026-10-31', '2026-11-19')).toBe(31);
    expect(salaryDays('2026-11-01', '2026-11-30', '2026-11-19')).toBe(19);
    expect(salaryDays('2026-12-01', '2026-12-31', '2026-11-19')).toBe(0);
  });

  it('reads the database answer in rupees', () => {
    const m = parseSalaryMonth({ from: '2026-10-01', to: '2026-10-31', unassigned_paid_paise: 150000, staff: [
      { roster_id: 'r', name: 'Ravi', job_title: 'Cook', is_active: true, monthly_salary_paise: 2400000, paid_leave_days: 3, present: 10, half_day: 2, leave: 3, absent: 1, advances_paise: 200000, paid_paise: 500000 },
      { roster_id: 's', name: 'Selvam', job_title: '', is_active: false, monthly_salary_paise: null, present: 0, half_day: 0, leave: 0, absent: 0, advances_paise: 0, paid_paise: 0 },
    ] });
    expect(m.unassignedPaid).toBe(1500);
    expect(m.staff[0]).toMatchObject({ monthlySalary: 24000, halfDay: 2, advances: 2000, paid: 5000 });
    expect(m.staff[1]?.monthlySalary).toBeNull();
    // Task 363: the days as stored, and the default from a database that does not send them yet.
    expect([m.staff[0]?.paidLeaveDays, m.staff[1]?.paidLeaveDays]).toEqual([3, 4]);
    expect(() => parseSalaryMonth({ staff: [{ name: 'x' }] })).toThrow();
  });
});

describe('Task 361: the payments behind a person’s totals', () => {
  const entry = (over: Record<string, unknown>) => ({
    id: 'a', type: 'spent' as const, entry_date: '2026-12-02', created_at: '2026-12-02T05:00:00Z', amount: 2000,
    paid: true, mode: 'cash' as const, category: 'Salary advance', note: null, voided_at: null, roster_id: 'p1', ...over,
  });
  it('lists one person’s expenses oldest first and marks the advances', () => {
    const list = salaryPayments([
      entry({ id: 'later', entry_date: '2026-12-09', category: 'Salaries', mode: 'upi', note: 'Part' }),
      entry({ id: 'first' }),
      entry({ id: 'other', roster_id: 'p2' }),
      entry({ id: 'deleted', voided_at: '2026-12-03T00:00:00Z' }),
      entry({ id: 'buy', type: 'bought' }),
    ], 'p1');
    expect(list.map((p) => [p.id, p.advance, p.how, p.note])).toEqual([
      ['first', true, 'Cash', ''],
      ['later', false, 'UPI', 'Part'],
    ]);
  });
  it('says Pay later for one not paid yet', () => {
    expect(salaryPayments([entry({ paid: false, mode: null })], 'p1')[0].how).toBe('Pay later');
  });
});
