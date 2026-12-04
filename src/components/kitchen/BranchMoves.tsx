import React, { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { colors } from '@/lib/pos/brand';
import { recentEntriesFrom, useKitchenAccess, useKitchenData } from '@/lib/pos/use-kitchen-store';
import { uniqueById } from '@/lib/pos/kitchen-paging';
import { entryBrief, formatDayLabel, formatMoney } from '@/lib/pos/kitchen-utils';
import { branchDays } from '@/lib/pos/kitchen-branch-hub-utils';
import type { KitchenEntry } from '@/lib/pos/kitchen-types';
import { useFetchedEntries } from './use-fetched-entries';
import { ENTRY_ICONS, entryIconTone } from './EntryList';
import { EntryActions } from './EntryActions';
import { ReportSelect } from './ReportSelect';
import { Empty, KScreen, LinkButton, Notice, Row, SearchBox, SkeletonRows } from './ui';

type Item =
  | { kind: 'day'; key: string; label: string; total: number }
  | { kind: 'entry'; key: string; entry: KitchenEntry; first: boolean; last: boolean };

const COPY = {
  sent: { total: 'Sent', empty: 'Nothing sent yet', search: 'Search items or notes' },
  received: { total: 'Received', empty: 'Nothing received yet', search: 'Search notes or amounts' },
} as const;

/** Task 345: every send, or every receipt, across the branches, day by day. */
export function BranchMoves({ type, header, wide }: { type: 'sent' | 'received'; header: React.ReactNode; wide: boolean }) {
  const data = useKitchenData();
  const { showAmounts } = useKitchenAccess();
  const [partyId, setPartyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [olderAsked, setOlderAsked] = useState(false);
  const recentFrom = recentEntriesFrom();
  const older = useFetchedEntries(olderAsked ? `${type}:${recentFrom}` : null, { before: recentFrom, types: [type] }, data.loadedAt);
  const olderWaiting = olderAsked && older.entries === null && older.error === null;
  const entries = useMemo(() => (olderAsked && older.entries ? uniqueById([...data.entries, ...older.entries]) : data.entries), [data.entries, olderAsked, older.entries]);
  const copy = COPY[type];
  const branches = useMemo(() => data.parties.filter((p) => p.kind === 'branch').map((p) => ({ id: p.id, label: p.name })), [data.parties]);

  const items = useMemo<Item[]>(() => {
    const days = branchDays(entries, type, data.partiesById, {
      partyId,
      query,
      searchable: (e) => [data.partiesById.get(e.party_id ?? '')?.name ?? '', entryBrief(e, data.itemsById), e.note ?? '', e.created_by, String(e.amount)],
    });
    return days.flatMap((day): Item[] => [
      { kind: 'day', key: `day-${day.date}`, label: formatDayLabel(day.date), total: day.total },
      ...day.entries.map((entry, i): Item => ({ kind: 'entry', key: entry.id, entry, first: i === 0, last: i === day.entries.length - 1 })),
    ]);
  }, [entries, type, data.partiesById, data.itemsById, partyId, query]);

  const open = openId ? entries.find((e) => e.id === openId) ?? null : null;
  const narrowed = partyId !== null || query.trim().length > 0;

  const top = (
    <View>
      {header}
      <View className={'mt-2.5 gap-2.5 ' + (wide ? 'flex-row items-end' : '')}>
        <View className={wide ? 'w-[260px]' : ''}>
          <ReportSelect outlined label="Branch" value={partyId} options={branches} emptyLabel="All branches" onChange={setPartyId} />
        </View>
        <View className={wide ? 'min-w-0 flex-1' : ''}><SearchBox value={query} onChange={setQuery} placeholder={copy.search} /></View>
      </View>
      {data.error ? <Notice text={data.error} action={<LinkButton label="Try again" onPress={data.refresh} />} /> : null}
      {older.error ? <Notice text={older.error} action={<LinkButton label="Try again" onPress={older.retry} />} /> : null}
    </View>
  );

  return (
    <KScreen scroll={false}>
      <View className="w-full max-w-[1120px] flex-1 self-center">
        <FlatList<Item>
          data={data.loaded ? items : []}
          keyExtractor={(item) => item.key}
          ListHeaderComponent={top}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
          refreshing={data.loading && data.loaded}
          onRefresh={data.refresh}
          initialNumToRender={14}
          windowSize={7}
          ListEmptyComponent={!data.loaded ? <SkeletonRows count={5} height={58} label="Loading entries" /> : olderWaiting ? null : <Empty title={narrowed ? 'Nothing matches' : copy.empty} />}
          ListFooterComponent={!data.loaded ? null : olderWaiting ? <ActivityIndicator accessibilityLabel="Loading older entries" color={colors.primary} className="my-4" />
            : !olderAsked ? <View className="mt-3 items-center"><LinkButton label="Load older entries" onPress={() => setOlderAsked(true)} /></View> : null}
          renderItem={({ item }) => {
            if (item.kind === 'day') {
              return (
                <View accessibilityRole="header" className="flex-row items-center justify-between gap-2 px-1 pb-2 pt-4">
                  <Text className="text-xs font-extrabold uppercase tracking-wide text-text-secondary">{item.label}</Text>
                  {showAmounts ? <Text className="text-[13px] font-bold text-text-secondary" style={{ fontVariant: ['tabular-nums'] }}>{copy.total} {formatMoney(item.total)}</Text> : null}
                </View>
              );
            }
            const { entry, first, last } = item;
            const name = data.partiesById.get(entry.party_id ?? '')?.name ?? 'Removed branch';
            const detail = [entry.replaces_id ? 'Edited' : '', entryBrief(entry, data.itemsById)].filter(Boolean).join(' · ');
            return (
              <View className={`overflow-hidden border-x border-border-soft bg-surface-elevated px-3.5 ${first ? 'rounded-t-[18px] border-t' : ''} ${last ? 'rounded-b-[18px] border-b' : ''}`}>
                <View style={last ? { marginBottom: -1 } : undefined}>
                  <Row icon={ENTRY_ICONS[entry.type]} iconTone={entryIconTone(entry)} title={name} subtitle={detail || undefined}
                    right={showAmounts ? formatMoney(entry.amount) : undefined} tone={type === 'received' ? 'in' : 'neutral'} onPress={() => setOpenId(entry.id)}
                    accessibilityLabel={`${copy.total} ${name}, ${showAmounts ? formatMoney(entry.amount) : detail}, ${formatDayLabel(entry.entry_date)}`} />
                </View>
              </View>
            );
          }}
        />
      </View>
      <EntryActions entry={open} onClose={() => setOpenId(null)} itemsById={data.itemsById} partiesById={data.partiesById} />
    </KScreen>
  );
}
