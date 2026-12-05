import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { ArrowDownLeft, ArrowDownWideNarrow, ArrowUpRight, ChevronRight, Plus } from 'lucide-react-native';
import { Text } from '@/components/ui/Typography';
import { semantic } from '@/lib/pos/brand';
import { useKitchenAccess, useKitchenData } from '@/lib/pos/use-kitchen-store';
import { useResponsive } from '@/lib/pos/useResponsive';
import { formatDayLabel, formatMoney, localDateKey, matchesSearch, sumDues } from '@/lib/pos/kitchen-utils';
import { fetchKitchenDues } from '@/lib/pos/kitchen-dues-service';
import { oldestByParty, sinceLabel, sortParties, type PartySort } from '@/lib/pos/kitchen-dues-utils';
import { branchActivity, branchNote, type DayAmount } from '@/lib/pos/kitchen-branch-hub-utils';
import type { KitchenParty } from '@/lib/pos/kitchen-types';
import { BranchMoves } from './BranchMoves';
import { BranchRequests } from './BranchRequests';
import { fetchDeliveryDifferences, fetchKitchenSupply } from '@/lib/pos/supply-service';
import type { Delivery } from '@/lib/pos/delivery-utils';
import type { SupplyList } from '@/lib/pos/supply-utils';
import { InvoiceWorkspace } from './InvoiceWorkspace';
import { ReportSelect } from './ReportSelect';
import { Avatar, Empty, GhostButton, IconButton, KHeader, KScreen, Notice, PrimaryButton, Row, SearchBox, Segmented, SkeletonRows } from './ui';

type HubTab = 'branches' | 'requests' | 'sent' | 'received' | 'invoices';
type BranchLine = { party: KitchenParty; balance: number; last: string | null };

const addBranch = (): void => router.push({ pathname: '/central-kitchen/party-form', params: { kind: 'branch' } });
const openBranch = (id: string): void => router.push({ pathname: '/central-kitchen/party/[id]', params: { id } });
const tabular = { fontVariant: ['tabular-nums' as const] };

/** What stands against a branch, in words only when it is not simply "yet to pay". */
const balanceWord = (balance: number): string | undefined => (balance > 0 ? undefined : balance < 0 ? 'paid ahead' : 'Settled');

/**
 * Task 345 (owner's pick, layout C): everything about the branches on one page. Send and Received
 * stay at the top, with the branches, their sends, their receipts and their invoices as tabs.
 */
export function BranchHub() {
  const data = useKitchenData();
  const { can, showAmounts } = useKitchenAccess();
  const { isTablet: wide } = useResponsive();
  const [tab, setTab] = useState<HubTab>('branches');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<PartySort>('pending');
  const [oldest, setOldest] = useState<ReadonlyMap<string, string | null>>(new Map());
  useEffect(() => {
    let live = true;
    void fetchKitchenDues(null, null, true).then((res) => { if (live && res.data) setOldest(oldestByParty(res.data)); });
    return () => { live = false; };
  }, [data.balances]);

  // Task 346: what the branches have asked for, looked at each time the page is shown.
  const [supply, setSupply] = useState<SupplyList | null>(null);
  const [supplyFailed, setSupplyFailed] = useState<string | null>(null);
  const [differences, setDifferences] = useState<Delivery[]>([]);
  const loadSupply = useCallback(async (): Promise<void> => {
    const [res, differ] = await Promise.all([fetchKitchenSupply(), fetchDeliveryDifferences()]);
    if (res.data) setSupply(res.data);
    if (differ.data) setDifferences(differ.data);
    setSupplyFailed(res.error ?? differ.error);
  }, []);
  useFocusEffect(useCallback(() => { void loadSupply(); }, [loadSupply]));
  const waiting = supply?.waiting.length ?? 0;
  // Everything from the branches that needs the kitchen, said in one line on the Branches tab.
  const needs = [
    differences.length > 0 ? `${differences.length} ${differences.length === 1 ? 'difference' : 'differences'} to approve` : null,
    waiting > 0 ? `${waiting} ${waiting === 1 ? 'request' : 'requests'} to send` : null,
  ].filter(Boolean).join(' · ');

  const mayInvoices = can('invoices.create') || can('invoices.receive') || can('invoices.cancel');
  const tabs: { value: HubTab; label: string }[] = [
    { value: 'branches', label: 'Branches' },
    { value: 'requests', label: 'Requests' },
    { value: 'sent', label: 'Sent' },
    { value: 'received', label: 'Received' },
    ...(mayInvoices ? [{ value: 'invoices' as const, label: 'Invoices' }] : []),
  ];

  const balanceOf = useMemo(() => new Map(data.balances.map((b) => [b.party_id, b])), [data.balances]);
  const activity = useMemo(() => branchActivity(data.entries), [data.entries]);
  const all = useMemo(() => data.parties.filter((p) => p.kind === 'branch'), [data.parties]);
  const lines = useMemo(() => sortParties(
    all.filter((p) => matchesSearch(query, p.name, p.phone)).map((p): BranchLine => ({ party: p, balance: balanceOf.get(p.id)?.balance ?? 0, last: balanceOf.get(p.id)?.last_entry_date ?? null })),
    sort,
    oldest,
  ), [all, query, balanceOf, sort, oldest]);
  const total = sumDues(data.balances, 'branch');
  const today = localDateKey();
  const mayAdd = can('setup.parties');

  const send = can('entries.send') ? <View className="flex-1"><PrimaryButton label="Send" icon={ArrowUpRight} onPress={() => router.push('/central-kitchen/send')} /></View> : null;
  const receive = can('entries.receive') ? <View className="flex-1"><GhostButton label="Received" tone="primary" icon={ArrowDownLeft} onPress={() => router.push('/central-kitchen/received')} /></View> : null;
  const actions = send || receive ? <>{send}{receive}</> : null;
  const add = mayAdd ? <IconButton icon={Plus} label="Add a branch" onPress={addBranch} /> : null;

  const finder = (
    <View className="flex-row items-center gap-2">
      <View className="min-w-0 flex-1"><SearchBox value={query} onChange={setQuery} placeholder="Search branches" /></View>
      <View className="w-[136px]">
        <ReportSelect label="Order" toolbar allowEmpty={false} triggerIcon={ArrowDownWideNarrow} value={sort}
          options={[{ id: 'pending', label: 'Most pending' }, { id: 'oldest', label: 'Oldest due' }, { id: 'name', label: 'Name' }]}
          triggerText={sort === 'pending' ? 'Pending' : sort === 'oldest' ? 'Oldest due' : 'Name'}
          onChange={(v) => { if (v === 'pending' || v === 'oldest' || v === 'name') setSort(v); }} />
      </View>
    </View>
  );

  const header = (
    <View>
      <KHeader title="Branches" right={wide ? <View className="flex-row items-center gap-2.5">{actions ? <View className="w-[320px] flex-row gap-2.5">{actions}</View> : null}{add}</View> : add ?? undefined} />
      {!wide && actions ? <View className="mb-2.5 flex-row gap-2.5">{actions}</View> : null}
      <View className={wide ? 'flex-row items-center justify-between gap-4' : ''}>
        <View style={wide ? { width: tabs.length * 112 } : undefined}>
          <Segmented options={tabs} value={tab} onChange={setTab} />
        </View>
        {wide && tab === 'branches' ? <View className="min-w-0 max-w-[420px] flex-1">{finder}</View> : null}
      </View>
    </View>
  );

  if (tab === 'invoices' && mayInvoices) return <InvoiceWorkspace listHeader={header} />;
  if (tab === 'requests') return <BranchRequests header={header} list={supply} differences={differences} error={supplyFailed} onReload={loadSupply} onDecided={() => void data.refresh()} />;
  if (tab === 'sent' || tab === 'received') return <BranchMoves key={tab} type={tab} header={header} wide={wide} />;

  const lastText = (day: DayAmount | null | undefined): string => day
    ? [formatDayLabel(day.date, today), showAmounts ? formatMoney(day.amount) : ''].filter(Boolean).join(' · ')
    : '—';

  const top = (
    <View>
      {header}
      {data.error ? <Notice text={data.error} /> : null}
      {needs ? (
        <Pressable onPress={() => setTab('requests')} accessibilityRole="button" accessibilityLabel={needs}
          className="mt-2.5 min-h-11 flex-row items-center justify-between gap-3 rounded-xl px-3.5 active:opacity-70 web:focus-visible:border web:focus-visible:border-primary" style={{ backgroundColor: semantic.warningSoft }}>
          <Text className="min-w-0 flex-1 text-sm font-extrabold" style={{ color: semantic.warning }}>{needs}</Text>
          <ChevronRight size={18} color={semantic.warning} />
        </Pressable>
      ) : null}
      {!wide ? <View className="mt-2.5">{finder}</View> : null}
      {wide ? (
        <View className="mt-3 flex-row gap-3 rounded-t-[18px] border border-border-soft bg-surface-tint px-4 py-2.5">
          <Text className="flex-[1.4] text-xs font-bold text-text-secondary">Branch</Text>
          <Text className="flex-1 text-xs font-bold text-text-secondary">Last sent</Text>
          <Text className="flex-1 text-xs font-bold text-text-secondary">Last received</Text>
          <Text className="w-[140px] text-right text-xs font-bold text-text-secondary">{showAmounts ? 'Yet to pay' : ''}</Text>
        </View>
      ) : showAmounts && all.length > 0 ? (
        <View className="flex-row items-center justify-between gap-2 px-1 pb-2 pt-4">
          <Text accessibilityRole="header" className="text-xs font-extrabold uppercase tracking-wide text-text-secondary">Yet to pay</Text>
          <Text className="text-base font-extrabold" style={{ color: total > 0 ? semantic.success : undefined, ...tabular }}>{formatMoney(total)}</Text>
        </View>
      ) : <View className="h-3" />}
    </View>
  );

  return (
    <KScreen scroll={false}>
      <View className="w-full max-w-[1120px] flex-1 self-center">
        <FlatList
          data={data.loaded ? lines : []}
          keyExtractor={(line) => line.party.id}
          ListHeaderComponent={top}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
          refreshing={data.loading && data.loaded}
          onRefresh={data.refresh}
          ListEmptyComponent={!data.loaded ? <SkeletonRows count={4} height={58} label="Loading branches" />
            : <Empty title={query ? 'No name matches that' : 'No branches yet'} body={query ? undefined : 'Add the outlets the kitchen sends to. A name is all it takes.'}
              action={query || !mayAdd ? undefined : <GhostButton small icon={Plus} tone="primary" label="Add a branch" onPress={addBranch} />} />}
          // The total belongs to the whole list, so a search hides it.
          ListFooterComponent={wide && data.loaded && lines.length > 0 && !query && showAmounts ? (
            <View className="flex-row gap-3 rounded-b-[18px] border-x border-b border-border-soft bg-surface-elevated px-4 py-3.5">
              <Text className="flex-1 text-sm font-extrabold text-text-primary">Total yet to pay</Text>
              <Text className="text-sm font-extrabold" style={{ color: total > 0 ? semantic.success : undefined, ...tabular }}>{formatMoney(total)}</Text>
            </View>
          ) : null}
          renderItem={({ item: { party, balance, last }, index }) => {
            const act = activity.get(party.id);
            const word = balanceWord(balance);
            const label = showAmounts ? `${party.name}, ${balance > 0 ? formatMoney(balance) : word}` : party.name;
            const end = index === lines.length - 1;
            if (wide) {
              return (
                <Pressable onPress={() => openBranch(party.id)} accessibilityRole="button" accessibilityLabel={label}
                  className={'min-h-14 flex-row items-center gap-3 border-x border-b border-border-soft bg-surface-elevated px-4 hover:bg-surface-tint active:bg-accent-soft web:focus-visible:border-primary ' + (end && (query || !showAmounts) ? 'rounded-b-[18px]' : '')}>
                  <Text className="flex-[1.4] text-sm font-bold text-text-primary" numberOfLines={1}>{party.name}</Text>
                  <Text className="flex-1 text-sm text-text-secondary" numberOfLines={1}>{lastText(act?.lastSent)}</Text>
                  <Text className="flex-1 text-sm text-text-secondary" numberOfLines={1}>{lastText(act?.lastReceived)}</Text>
                  <View className="w-[140px] items-end">
                    {showAmounts && balance !== 0 ? <Text className="text-sm font-extrabold" style={{ color: balance > 0 ? semantic.success : undefined, ...tabular }}>{formatMoney(Math.abs(balance))}</Text> : null}
                    {showAmounts && word ? <Text className="text-xs text-text-secondary">{word}</Text> : null}
                  </View>
                </Pressable>
              );
            }
            const due = sort === 'oldest' && balance > 0 && oldest.has(party.id) ? sinceLabel(oldest.get(party.id)) : null;
            const note = due ? `Due ${due}` : branchNote(act, last, today, (day) => formatDayLabel(day, today), showAmounts ? formatMoney : null);
            return (
              <View className={`overflow-hidden border-x border-border-soft bg-surface-elevated px-3.5 ${index === 0 ? 'rounded-t-[18px] border-t' : ''} ${end ? 'rounded-b-[18px] border-b' : ''}`}>
                <View style={end ? { marginBottom: -1 } : undefined}>
                  <Row lead={<Avatar name={party.name} size={40} />} title={party.name} subtitle={note}
                    right={showAmounts && balance !== 0 ? formatMoney(Math.abs(balance)) : undefined} rightSub={showAmounts ? word : undefined}
                    tone={balance > 0 ? 'in' : 'neutral'} onPress={() => openBranch(party.id)} accessibilityLabel={label} />
                </View>
              </View>
            );
          }}
        />
      </View>
    </KScreen>
  );
}
