/**
 * Task 361: one person's salary for a month, with every advance and payment by date. The same
 * view opens from Salary, from Staff and from Month overview.
 */
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { Text } from '@/components/ui/Typography';
import { Notice, PrimaryButton, Sheet, SkeletonRows, TextField } from '@/components/kitchen/ui';
import { colors, semantic } from '@/lib/pos/brand';
import { kitchenMonthLabel, kitchenMonthRange, kitchenToday, shiftKitchenMonth } from '@/lib/pos/kitchen-analytics-utils';
import { fetchKitchenSalaryMonth, setKitchenStaffPaidLeave, setKitchenStaffSalary } from '@/lib/pos/kitchen-salary-service';
import { fetchKitchenEntries } from '@/lib/pos/kitchen-service';
import { SALARY_DAY_BASIS, salaryDays, salaryFigures, salaryPayments, type SalaryPayment, type SalaryPerson } from '@/lib/pos/kitchen-salary-utils';
import { cleanTypedNumber, formatDayLabel, formatMoney } from '@/lib/pos/kitchen-utils';

const tabular = { fontVariant: ['tabular-nums' as const] };
const control = 'min-h-12 min-w-12 items-center justify-center rounded-xl hover:bg-accent-soft active:opacity-60 web:focus-visible:border web:focus-visible:border-primary';
const half = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1));

type Loaded = { key: string; person: SalaryPerson | null; payments: SalaryPayment[]; error: string | null };

/** The person's month: their row from the salary function and the expenses that name them. */
function useStaffMonth(rosterId: string, month: string, refresh: number): Loaded | null {
  const key = `${rosterId}:${month}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    let live = true;
    const range = kitchenMonthRange(month);
    void Promise.all([
      fetchKitchenSalaryMonth(range.startDate, range.endDate),
      fetchKitchenEntries({ from: range.startDate, to: range.endDate, types: ['spent'] }),
    ]).then(([salary, entries]) => {
      if (!live) return;
      setLoaded({
        key,
        person: salary.data?.staff.find((p) => p.rosterId === rosterId) ?? null,
        payments: salaryPayments(entries.data ?? [], rosterId),
        error: salary.error ?? entries.error,
      });
    });
    return () => { live = false; };
  }, [key, rosterId, month, refresh]);
  // A refresh keeps the figures on screen; another person or month does not.
  return loaded?.key === key ? loaded : null;
}

function Line({ label, sub, value, strong = false, tone }: { label: string; sub?: string; value: string; strong?: boolean; tone?: string }) {
  return (
    <View className="min-h-11 flex-row items-center gap-3 py-1.5">
      <View className="min-w-0 flex-1">
        <Text className={`text-[15px] text-text-primary ${strong ? 'font-extrabold' : 'font-bold'}`}>{label}</Text>
        {sub ? <Text className="text-xs font-semibold text-text-secondary" style={tabular}>{sub}</Text> : null}
      </View>
      <Text className={strong ? 'text-xl font-extrabold' : 'text-[15px] font-bold'} style={{ ...tabular, color: tone ?? colors.textPrimary }}>{value}</Text>
    </View>
  );
}

/** One of this person's terms: the whole row is tapped to change it. */
function Setting({ label, value, mayEdit, onPress }: { label: string; value: string; mayEdit: boolean; onPress: () => void }) {
  return (
    <Pressable disabled={!mayEdit} onPress={onPress} accessibilityRole={mayEdit ? 'button' : undefined} accessibilityLabel={`${label}: ${value}`}
      className={`-mx-2 min-h-12 flex-row items-center gap-2 rounded-xl px-2 ${mayEdit ? 'hover:bg-accent-soft active:bg-accent-soft' : ''}`}>
      <Text className="min-w-0 flex-1 text-[15px] font-bold text-text-primary">{label}</Text>
      <Text className={`text-[15px] font-bold ${mayEdit ? 'text-primary' : 'text-text-primary'}`} style={tabular}>{value}</Text>
      {mayEdit ? <ChevronRight size={16} color={colors.primary} /> : null}
    </Pressable>
  );
}

/** A total, then the payments that make it up, each on its day. */
function Payments({ label, total, list, empty }: { label: string; total: number; list: readonly SalaryPayment[]; empty: string }) {
  return (
    <View className="border-t border-border-soft">
      <Line label={label} sub={list.length === 0 ? empty : undefined} value={total ? `− ${formatMoney(total)}` : formatMoney(0)} />
      {list.length > 0 ? (
        <View className="mb-2 rounded-xl bg-surface-tint px-3">
          {list.map((p, i) => (
            <View key={p.id} testID="staff-salary-payment" className={`min-h-11 flex-row items-center gap-3 py-1.5 ${i ? 'border-t border-border-soft' : ''}`}>
              <Text className="w-[84px] text-[13px] font-bold text-text-primary" style={tabular}>{formatDayLabel(p.date, '')}</Text>
              <Text className="min-w-0 flex-1 text-xs font-semibold text-text-secondary" numberOfLines={2}>{[p.how, p.note].filter(Boolean).join(' · ')}</Text>
              <Text className="text-sm font-bold text-text-primary" style={tabular}>{formatMoney(p.amount)}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** The month as a short statement: salary, what was earned, advances and payments, what is left. */
export function StaffSalaryDetail({ rosterId, month, refresh = 0, mayEdit, onSaved }: {
  rosterId: string; month: string; refresh?: number; mayEdit: boolean; onSaved?: () => void;
}) {
  const [saves, setSaves] = useState(0);
  const loaded = useStaffMonth(rosterId, month, refresh * 1000 + saves);
  const [editing, setEditing] = useState<'salary' | 'leave' | null>(null);
  const [amount, setAmount] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => { setEditing(null); setSaveError(null); }, [rosterId, month]);

  if (!loaded) return <SkeletonRows count={4} height={40} label="Loading salary" />;
  if (loaded.error) return <Notice text={loaded.error} />;
  const person = loaded.person;
  if (!person) return <Text className="py-4 text-sm font-semibold text-text-secondary">Nothing recorded for this month.</Text>;

  const today = kitchenToday();
  const range = kitchenMonthRange(month, today);
  const f = salaryFigures(person, salaryDays(range.startDate, range.endDate, today));
  const advances = loaded.payments.filter((p) => p.advance);
  const paid = loaded.payments.filter((p) => !p.advance);
  const typed = Number(amount);
  const leaveTooHigh = editing === 'leave' && typed > 31;
  const changed = amount.trim() !== '' && Number.isFinite(typed) && !leaveTooHigh
    && typed !== (editing === 'leave' ? person.paidLeaveDays : person.monthlySalary);
  const startEdit = (what: 'salary' | 'leave'): void => {
    const now = what === 'leave' ? person.paidLeaveDays : person.monthlySalary;
    setAmount(now === null ? '' : String(now));
    setSaveError(null);
    setEditing(what);
  };
  const save = async (): Promise<void> => {
    if (!changed || saving) return;
    setSaving(true);
    setSaveError(null);
    const res = editing === 'leave' ? await setKitchenStaffPaidLeave(rosterId, typed) : await setKitchenStaffSalary(rosterId, typed);
    setSaving(false);
    if (res.error) { setSaveError(res.error); return; }
    setEditing(null);
    setSaves((n) => n + 1);
    onSaved?.();
  };
  const attendance = [
    `Present ${person.present}`,
    person.halfDay ? `Half day ${person.halfDay}` : '',
    person.leave ? `Leave ${person.leave}${f.unpaidOffs ? ` (${f.unpaidOffs} unpaid)` : ''}` : '',
    person.absent ? `Absent ${person.absent}` : '',
    f.unmarked ? `Not marked ${f.unmarked}` : '',
  ].filter(Boolean).join(' · ');
  const salaryText = person.monthlySalary === null ? (mayEdit ? 'Set' : 'Not set') : formatMoney(person.monthlySalary);

  const editor = (
    <View className="gap-2 pb-3">
      <Text className="pt-1 text-[15px] font-bold text-text-primary">{editing === 'leave' ? 'Paid leave days a month' : 'Monthly salary'}</Text>
      {editing === 'leave' ? (
        <TextField key="leave" label="Paid leave days a month" value={amount} onChange={(t) => setAmount(cleanTypedNumber(t, 0))} keyboardType="numeric" big autoFocus placeholder="0" />
      ) : (
        <TextField key="salary" label="Monthly salary" value={amount} onChange={(t) => setAmount(cleanTypedNumber(t, 2))} keyboardType="decimal-pad" prefix="₹" big autoFocus placeholder="0" />
      )}
      {editing === 'salary' && typed > 0 ? <Text className="text-xs font-semibold text-text-secondary">{formatMoney(typed / SALARY_DAY_BASIS)} a day</Text> : null}
      {saveError ? <Notice text={saveError} /> : null}
      <PrimaryButton label="Save" onPress={() => void save()} disabled={!changed} loading={saving}
        reason={changed ? undefined : leaveTooHigh ? 'Enter 0 to 31' : editing === 'leave' ? 'Enter the days' : 'Enter the salary'} />
      <Pressable accessibilityRole="button" onPress={() => setEditing(null)} className={control}><Text className="text-sm font-bold text-primary">Cancel</Text></Pressable>
    </View>
  );

  return (
    <View testID="staff-salary-detail">
      {editing === 'salary' ? editor : <Setting label="Monthly salary" value={salaryText} mayEdit={mayEdit} onPress={() => startEdit('salary')} />}
      {/* Task 363: kept with the salary, so there is nothing to set until that is. */}
      {person.monthlySalary === null ? null : editing === 'leave' ? editor : (
        <Setting label="Paid leave" value={`${person.paidLeaveDays} ${person.paidLeaveDays === 1 ? 'day' : 'days'} a month`} mayEdit={mayEdit} onPress={() => startEdit('leave')} />
      )}
      <View className="border-t border-border-soft">
        <Line label="Earned" sub={f.unpaidDays ? `${half(f.unpaidDays)} ${f.unpaidDays === 1 ? 'day' : 'days'} unpaid` : 'No days unpaid'} value={f.earned === null ? '—' : formatMoney(f.earned)} />
        <Text className="pb-2 text-xs font-semibold text-text-secondary">{attendance}</Text>
      </View>
      <Payments label="Advances" total={person.advances} list={advances} empty="None this month" />
      <Payments label="Salary paid" total={person.paid} list={paid} empty="Nothing paid yet" />
      {f.due === null ? null : (
        <View className="border-t border-border">
          <Line strong label={f.due < 0 ? 'Paid ahead' : 'To pay'} value={formatMoney(Math.abs(f.due))} tone={f.due < 0 ? semantic.danger : undefined} />
        </View>
      )}
    </View>
  );
}

/** The detail in a sheet, with arrows to look at other months. */
export function StaffSalarySheet({ person, month, mayEdit, onClose, onSaved }: {
  /** Null while closed. */
  person: { rosterId: string; name: string } | null;
  /** The month it opens on. */
  month: string;
  mayEdit: boolean; onClose: () => void; onSaved?: () => void;
}) {
  const [shown, setShown] = useState(month);
  const [last, setLast] = useState(person);
  useEffect(() => { if (person) { setLast(person); setShown(month); } }, [person, month]);
  // The name and figures stay while the sheet slides away.
  const open = person ?? last;
  const current = kitchenToday().slice(0, 7);
  return (
    <Sheet visible={person !== null} onClose={onClose} title={open?.name ?? 'Salary'}>
      <View className="mb-1 flex-row items-center justify-between">
        <Pressable accessibilityRole="button" accessibilityLabel="Previous salary month" onPress={() => setShown((m) => shiftKitchenMonth(m, -1))} className={control}><ChevronLeft size={18} color={colors.primary} /></Pressable>
        <Text className="text-sm font-bold text-text-primary">{kitchenMonthLabel(shown)}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Next salary month" disabled={shown >= current} accessibilityState={{ disabled: shown >= current }} onPress={() => setShown((m) => shiftKitchenMonth(m, 1))} className={control + (shown >= current ? ' opacity-40' : '')}><ChevronRight size={18} color={colors.primary} /></Pressable>
      </View>
      {open ? <StaffSalaryDetail rosterId={open.rosterId} month={shown} mayEdit={mayEdit} onSaved={onSaved} /> : null}
    </Sheet>
  );
}
