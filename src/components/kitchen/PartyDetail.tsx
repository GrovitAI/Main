import React, { useEffect, useMemo, useState } from 'react';
import { Linking, Pressable, View, type LayoutChangeEvent } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { router } from 'expo-router';
import { backToKitchen } from '@/lib/pos/kitchen-nav';
import { ArrowDownLeft, ArrowUp, ArrowUpRight, FileText, Flag, History, MessageCircle, Pencil, ShoppingBag, Trash2 } from 'lucide-react-native';
import { setKitchenPartyActive } from '@/lib/pos/kitchen-service';
import { useKitchenAccess, useKitchenData, useKitchenStore } from '@/lib/pos/use-kitchen-store';
import { confirmAction } from '@/lib/pos/dialogs';
import { colors, semantic } from '@/lib/pos/brand';
import { formatDayLabel, formatMoney, localDateKey, matchesSearch, statementLine, statementRows, whatsappUrl } from '@/lib/pos/kitchen-utils';
import { fetchKitchenDues } from '@/lib/pos/kitchen-dues-service';
import { ageBucket, ageingOf, oldestOpen } from '@/lib/pos/kitchen-dues-utils';
import type { KitchenEntry } from '@/lib/pos/kitchen-types';
import type { KitchenAgeBucket, KitchenDue } from '@/lib/pos/kitchen-dues-types';
import { AgeingStrip, DueTag } from './Dues';
import { Card, DateTile, Empty, GhostButton, KHeader, LinkButton, MoneyFigure, MoreMenu, Notice, PrimaryButton, Row, SearchBox, Section, SkeletonRows, SPLIT_FROM, stickySide, Toggle, useDesktopDensity, type MenuItem } from './ui';
import { useResponsive } from '@/lib/pos/useResponsive';
import { EntryActions } from './EntryActions';
import { useFetchedEntries } from './use-fetched-entries';
import { ShareStatementSheet } from './ShareStatementSheet';
import { hoverLink } from '@/lib/pos/web-hover';

type Props = {
  partyId: string;
  standalone?: boolean;
  onRemoved?: () => void;
};

/** One branch or vendor: what it owes or is owed, and the give-and-take behind the figure. */
export function PartyDetail({ partyId, standalone = false, onRemoved }: Props) {
  const data = useKitchenData();
  const desktop = useDesktopDensity();
  const party = data.partiesById.get(partyId) ?? null;
  const balance = data.balances.find((b) => b.party_id === partyId)?.balance ?? 0;
  // Task 342: the running figure starts at the opening balance, so the statement asks for every
  // entry of this name, not just the recent ones the store holds.
  const own = useFetchedEntries(partyId, { party_id: partyId }, data.loadedAt);
  const rows = useMemo(() => (party && own.entries ? statementRows(own.entries, partyId, party.kind, party.opening) : []), [own.entries, partyId, party]);
  const waiting = own.entries === null;
  const [open, setOpen] = useState<KitchenEntry | null>(null);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { can, showAmounts } = useKitchenAccess();
  const [width, setWidth] = useState(0);
  const split = desktop && width >= SPLIT_FROM;
  const phone = !useResponsive().isTablet;
  // Both the empty and the loaded view measure, so the width is known from the first render.
  const measure = (e: LayoutChangeEvent): void => setWidth(e.nativeEvent.layout.width);

  // Task 316: what is still open on each bill (matches by hand first, then oldest first), loaded
  // again whenever the balance moves; the statement can show only what is open, by age, or a search.
  const [loadedDues, setLoadedDues] = useState<{ party: string; list: KitchenDue[] } | null>(null);
  const [duesError, setDuesError] = useState<string | null>(null);
  const [openOnly, setOpenOnly] = useState(false);
  const [bucket, setBucket] = useState<KitchenAgeBucket | null>(null);
  const [query, setQuery] = useState('');
  useEffect(() => {
    let live = true;
    void fetchKitchenDues(partyId).then((res) => {
      if (!live) return;
      setDuesError(res.error);
      if (res.data) setLoadedDues({ party: partyId, list: res.data });
    });
    return () => { live = false; };
  }, [partyId, balance]);
  useEffect(() => { setBucket(null); setOpenOnly(false); setQuery(''); setSharing(false); }, [partyId]);
  const dues = loadedDues?.party === partyId ? loadedDues.list : null;
  const today = localDateKey();
  const dueById = useMemo(() => new Map((dues ?? []).filter((d) => d.entry_id !== null).map((d) => [d.entry_id as string, d])), [dues]);
  const openingDue = dues?.find((d) => d.entry_id === null) ?? null;
  const ageing = useMemo(() => ageingOf(dues ?? [], today), [dues, today]);
  const oldest = dues ? oldestOpen(dues) : undefined;
  const shownRows = useMemo(() => rows.filter(({ entry }) => {
    const due = dueById.get(entry.id);
    if ((openOnly || bucket) && (!due || due.open <= 0)) return false;
    if (bucket && due && ageBucket(due.entry_date, today) !== bucket) return false;
    if (!query.trim()) return true;
    const line = statementLine(entry, data.itemsById);
    return matchesSearch(query, line.title, line.subtitle, entry.note, String(entry.amount), formatMoney(entry.amount), formatDayLabel(entry.entry_date));
  }), [rows, dueById, openOnly, bucket, query, today, data.itemsById]);
  const showOpening = party !== null && party.opening !== 0 && !query.trim()
    && (!(openOnly || bucket) || ((openingDue?.open ?? 0) > 0 && (bucket === null || bucket === 'over60')));

  if (!party) {
    return (
      <View onLayout={measure}>
        {standalone ? <KHeader title="Name" onBack={() => backToKitchen()} /> : null}
        <Empty title="This name is no longer in the list" />
      </View>
    );
  }
  const isBranch = party.kind === 'branch';
  const tone = balance === 0 ? colors.textSecondary : colors.textPrimary;
  const label = balance > 0 ? (isBranch ? 'Yet to pay' : 'We owe') : balance < 0 ? (isBranch ? 'Paid ahead' : 'Overpaid') : 'Settled';

  const remove = () => {
    confirmAction('Remove this name?', `${party.name} leaves the list${balance !== 0 ? ` with ${formatMoney(Math.abs(balance))} still ${isBranch ? 'owed' : 'to be paid'}` : ''}. Past entries stay in the history.`, 'Remove', () => {
      void (async () => {
        const res = await setKitchenPartyActive(party.id, false);
        if (res.error) {
          setError(res.error);
          return;
        }
        await data.load(true);
        useKitchenStore.getState().setNotice(`${party.name} removed`);
        if (onRemoved) onRemoved();
        else if (standalone) backToKitchen();
      })();
    });
  };

  const figure = (
    <>
      <MoneyFigure text={showAmounts ? formatMoney(Math.abs(balance)) : '—'} size={desktop ? 28 : 38} color={tone} />
      {balance > 0 && oldest !== undefined ? (
        <Text className="mt-1 text-xs font-bold text-text-secondary">Oldest due {oldest === null ? 'from before the app' : formatDayLabel(oldest)}</Text>
      ) : null}
      {party.phone && !phone ? (
        <Pressable onPress={() => void Linking.openURL(whatsappUrl('', party.phone)).catch(() => undefined)} accessibilityRole="link" accessibilityLabel={`WhatsApp ${party.name}`} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8, minHeight: 32, opacity: pressed ? 0.6 : 1 })}>
          <MessageCircle size={16} color={semantic.success} />
          <Text style={{ color: semantic.success, fontSize: 13, fontWeight: '700' }}>{party.phone}</Text>
        </Pressable>
      ) : null}
    </>
  );
  const whatsapp = party.phone && phone ? (
    <Pressable onPress={() => void Linking.openURL(whatsappUrl('', party.phone)).catch(() => undefined)} accessibilityRole="link" accessibilityLabel={`WhatsApp ${party.name}`}
      className="min-h-11 flex-row items-center gap-1.5 rounded-lg px-1 active:opacity-60">
      <MessageCircle size={18} color={semantic.success} />
      <Text style={{ color: semantic.success, fontSize: 14, fontWeight: '700' }}>WhatsApp {party.name}</Text>
    </Pressable>
  ) : null;
  // Task 343: the month's statement as a PDF; it shows amounts, so it needs both permissions.
  const statement = can('reports.export') && showAmounts ? (
    <Pressable onPress={() => { own.refresh(); setSharing(true); }} accessibilityRole="button" accessibilityLabel={`Share statement for ${party.name}`} {...hoverLink}
      className="min-h-11 flex-row items-center gap-1.5 rounded-lg px-1 active:opacity-60">
      <FileText size={phone ? 18 : 16} color={colors.primary} />
      <Text style={{ color: colors.primary, fontSize: phone ? 14 : 13, fontWeight: '700' }}>Share statement</Text>
    </Pressable>
  ) : null;
  const links = whatsapp || statement ? <View className="mt-2 flex-row flex-wrap items-center justify-between gap-x-4">{whatsapp}{statement}</View> : null;
  const actions = isBranch ? (
    <>
      {can('entries.receive') ? <View className={split ? undefined : 'flex-1'}><PrimaryButton label="Received" icon={phone ? ArrowDownLeft : undefined} onPress={() => router.push({ pathname: '/central-kitchen/received', params: { party: party.id } })} /></View> : null}
      {can('entries.send') ? <View className={split ? undefined : 'flex-1'}><GhostButton label="Send" tone="primary" icon={phone ? ArrowUpRight : undefined} onPress={() => router.push({ pathname: '/central-kitchen/send', params: { party: party.id } })} /></View> : null}
    </>
  ) : (
    <>
      {can('entries.pay') ? <View className={split ? undefined : 'flex-1'}><PrimaryButton label="Pay" icon={phone ? ArrowUp : undefined} onPress={() => router.push({ pathname: '/central-kitchen/spent', params: { party: party.id, kind: 'vendor' } })} /></View> : null}
      {can('entries.buy') ? <View className={split ? undefined : 'flex-1'}><GhostButton label="Bought" tone="primary" icon={phone ? ShoppingBag : undefined} onPress={() => router.push({ pathname: '/central-kitchen/bought', params: { party: party.id } })} /></View> : null}
    </>
  );
  const history = (
    <Section title="Give and take">
      {balance > 0 && dues && showAmounts ? <View className="mb-2.5"><AgeingStrip ageing={ageing} value={bucket} onChange={setBucket} /></View> : null}
      {rows.length > 0 ? <View className="mb-2.5"><SearchBox value={query} onChange={setQuery} placeholder="Search this statement" /></View> : null}
      <Card padded={false} style={{ paddingHorizontal: 14, overflow: 'hidden' }}>
        {rows.length > 0 && dues ? <View style={{ marginHorizontal: -14, marginTop: -1 }}><Toggle label="Open only" on={openOnly} onChange={setOpenOnly} /></View> : null}
        {rows.length > 0 && shownRows.length === 0 && !showOpening ? <Empty title={query.trim() ? 'No match' : 'Nothing open here'} /> : null}
        {waiting && !own.error ? <View className="py-3"><SkeletonRows count={4} label="Loading the statement" /></View> : null}
        {!waiting && rows.length === 0 && party.opening === 0 ? (
          <Empty title="Nothing yet" body={isBranch ? 'Sends and payments from this branch will show here, with the figure after each.' : 'Buys and payments to this vendor will show here, with the figure after each.'} />
        ) : (
          shownRows.map(({ entry, balanceAfter }) => {
            const moneyBack = entry.type === 'received' || entry.type === 'paid';
            const line = statementLine(entry, data.itemsById);
            const due = dueById.get(entry.id);
            return (
              <Row
                key={entry.id}
                lead={<DateTile date={entry.entry_date} tone={moneyBack ? 'in' : 'neutral'} />}
                title={line.title}
                subtitle={line.subtitle}
                right={showAmounts ? `${moneyBack ? '−' : ''}${formatMoney(entry.amount)}` : undefined}
                rightSub={showAmounts ? `Bal ${formatMoney(balanceAfter)}` : undefined}
                tone={moneyBack ? 'in' : 'neutral'}
                tag={due ? <DueTag due={due} showAmounts={showAmounts} /> : undefined}
                onPress={() => setOpen(entry)}
              />
            );
          })
        )}
        {showOpening && !waiting ? (
          // The oldest line: what stood between us before the app, set on the name's edit page.
          <Row
            icon={phone ? Flag : undefined}
            title="Opening balance"
            subtitle="Before this app started"
            right={showAmounts ? formatMoney(Math.abs(party.opening)) : undefined}
            rightSub={!showAmounts ? undefined : party.opening > 0 ? (isBranch ? 'yet to pay' : 'we owed') : isBranch ? 'paid ahead' : 'overpaid'}
            tone="neutral"
            tag={openingDue ? <DueTag due={openingDue} showAmounts={showAmounts} /> : undefined}
          />
        ) : null}
      </Card>
      {own.error ? <Notice text={own.error} action={<LinkButton label="Try again" onPress={own.retry} />} /> : null}
      {duesError ? <Notice text={duesError} /> : null}
    </Section>
  );
  // Task 314: Pending from earlier for this name, beside editing and removing it.
  const menu: MenuItem[] = [
    ...((isBranch ? can('entries.receive') : can('entries.buy')) ? [{ label: 'Pending from earlier', icon: History, onPress: () => router.push({ pathname: '/central-kitchen/carried', params: { party: party.id } } as never) }] : []),
    ...(can('setup.parties') ? [
      { label: `Edit ${isBranch ? 'branch' : 'vendor'}`, icon: Pencil, onPress: () => router.push({ pathname: '/central-kitchen/party-form', params: { id: party.id, kind: party.kind } }) },
      { label: `Remove ${isBranch ? 'branch' : 'vendor'}`, icon: Trash2, tone: 'out' as const, onPress: remove },
    ] : []),
  ];
  const balanceLabel = <Text className="text-text-secondary" style={{ fontSize: 14, fontWeight: '700' }}>{label}</Text>;

  return (
    <View onLayout={measure}>
      <KHeader
        title={party.name}
        subtitle={(isBranch ? 'Branch' : 'Vendor') + (phone && party.phone ? ` · ${party.phone}` : '')}
        onBack={standalone ? () => backToKitchen() : undefined}
        large={!standalone}
        right={menu.length > 0 ? <MoreMenu label={`More for ${party.name}`} items={menu} /> : undefined}
      />
      {split ? (
        // Task 222 (Polaris details layout): the give-and-take takes the wide column; the figure,
        // the two actions and the WhatsApp number sit in a narrow column beside it.
        <View className="flex-row items-start gap-4">
          <View className="min-w-0 flex-1">{history}</View>
          <View className="w-64 shrink-0" style={stickySide}>
            <Section title={label}>
              <Card>
                {figure}
                <View className="mt-3 gap-2">{actions}</View>
                {links}
                {error ? <Notice text={error} /> : null}
              </Card>
            </Section>
          </View>
        </View>
      ) : (
        <>
          <Card>
            <View className={desktop ? 'flex-row items-center gap-4' : undefined}>
              <View className={desktop ? 'min-w-0 flex-1' : undefined}>
                {balanceLabel}
                <View className="mt-0.5">{figure}</View>
              </View>
              <View className={desktop ? 'w-64 shrink-0 flex-row gap-2' : 'flex-row'} style={desktop ? undefined : { gap: 10, marginTop: 14 }}>{actions}</View>
            </View>
            {links}
            {error ? <Notice text={error} /> : null}
          </Card>
          {history}
        </>
      )}
      <ShareStatementSheet visible={sharing} onClose={() => setSharing(false)} party={party} entries={own.entries} error={own.error} onRetry={own.retry} itemsById={data.itemsById} />
      <EntryActions entry={open} onClose={() => setOpen(null)} itemsById={data.itemsById} partiesById={data.partiesById} />
    </View>
  );
}
