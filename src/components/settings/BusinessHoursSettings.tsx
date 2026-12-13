import { useState } from 'react';
import { View } from 'react-native';
import { Notice, PrimaryButton, SelectRow, SettingsGroup } from '@/components/kitchen/ui';
import { Text } from '@/components/ui/Typography';
import { saveBusinessHours } from '@/lib/pos/branch-service';
import { businessHoursOf, closesNextDay, dayStartClock, formatClock } from '@/lib/pos/reporting-utils';
import type { Branch } from '@/lib/pos/session-context';
import { useSessionStore } from '@/lib/pos/use-session-store';

const HALF_HOURS: readonly string[] = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

/** Every half hour, plus a saved time that is not on one. */
const times = (saved: string): string[] => (saved && !HALF_HOURS.includes(saved) ? [...HALF_HOURS, saved].sort() : [...HALF_HOURS]);

/**
 * Task 366: when a branch opens and closes, which decides the day a sale counts on. The owner sets it for
 * any branch (the database allows nobody else). A closing time at or before the opening time is the next day.
 */
export function BusinessHoursSettings() {
  const session = useSessionStore((s) => s.session);
  // The Central Kitchen sells nothing, so it has no hours to set.
  const branches: Branch[] = (session?.accessibleBranches ?? []).filter((b) => b.is_active && b.branch_type !== 'CENTRAL_KITCHEN' && b.branch_type !== 'WAREHOUSE');
  const [picked, setPicked] = useState<string>(session?.branchId ?? '');
  const branch = branches.find((b) => b.id === picked) ?? branches[0];
  const saved = businessHoursOf(branch);
  // What has been chosen and not yet saved; empty shows what is saved.
  const [draft, setDraft] = useState<{ opens?: string; closes?: string }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const opens = draft.opens ?? saved?.opens_at ?? '';
  const closes = draft.closes ?? saved?.closes_at ?? '';
  const complete = opens !== '' && closes !== '' && opens !== closes;
  const changed = complete && (opens !== saved?.opens_at || closes !== saved?.closes_at);
  const nextDay = (time: string): boolean => opens !== '' && closesNextDay({ opens_at: opens, closes_at: time });

  const edit = (next: { opens?: string; closes?: string }) => { setDraft((d) => ({ ...d, ...next })); setError(null); setNotice(null); };
  const switchBranch = (id: string) => { setPicked(id); setDraft({}); setError(null); setNotice(null); };

  const save = async () => {
    if (!branch || !changed) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await saveBusinessHours(branch.id, { opens_at: opens, closes_at: closes });
    setBusy(false);
    if (res.error) { setError(res.error); return; }
    // The till and reports on this device follow at once.
    useSessionStore.setState((state) => (state.session
      ? { session: { ...state.session, accessibleBranches: state.session.accessibleBranches.map((b) => (b.id === branch.id ? { ...b, opens_at: opens, closes_at: closes } : b)) } }
      : {}));
    setDraft({});
    setNotice(`Saved for ${branch.name}.`);
  };

  if (!branch) return <Notice text="No branch to set hours for." />;

  return (
    <View style={{ gap: 12 }}>
      {error ? <Notice text={error} /> : null}
      {notice ? <Notice tone="in" text={notice} /> : null}
      {branches.length > 1 ? (
        <SettingsGroup>
          <SelectRow label="Outlet" value={branch.id} options={branches.map((b) => ({ value: b.id, label: b.name }))} onChange={switchBranch} disabled={busy} />
        </SettingsGroup>
      ) : null}
      <SettingsGroup>
        <SelectRow label="Opens" value={opens} valueLabel={opens ? formatClock(opens) : 'Choose'} disabled={busy}
          options={times(saved?.opens_at ?? '').map((t) => ({ value: t, label: formatClock(t) }))} onChange={(t) => edit({ opens: t })} />
        <SelectRow label="Closes" value={closes} valueLabel={closes ? `${formatClock(closes)}${nextDay(closes) ? ', next day' : ''}` : 'Choose'} disabled={busy}
          options={times(saved?.closes_at ?? '').filter((t) => t !== opens).map((t) => ({ value: t, label: `${formatClock(t)}${nextDay(t) ? ', next day' : ''}` }))} onChange={(t) => edit({ closes: t })} />
        {complete ? (
          <View className="min-h-[56px] flex-row items-center justify-between gap-3 border-t border-border-soft px-3.5">
            <Text className="text-[15px] font-bold text-text-primary">New day starts</Text>
            <Text className="text-sm font-bold text-text-secondary">{formatClock(dayStartClock({ opens_at: opens, closes_at: closes }))}</Text>
          </View>
        ) : null}
      </SettingsGroup>
      {changed ? <PrimaryButton label="Save" onPress={() => void save()} loading={busy} /> : null}
    </View>
  );
}
