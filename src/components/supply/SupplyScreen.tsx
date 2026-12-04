import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Plus } from 'lucide-react-native';
import { Text } from '@/components/ui/Typography';
import { KeyboardAvoider } from '@/components/ui/KeyboardAvoider';
import { colors } from '@/lib/pos/brand';
import { confirmAction } from '@/lib/pos/dialogs';
import { matchesSearch } from '@/lib/pos/kitchen-utils';
import { useUIContext } from '@/lib/pos/ui-context';
import { cancelSupplyRequest, fetchMySupplyRequests, fetchSupplyItems, saveSupplyRequest } from '@/lib/pos/supply-service';
import { supplyCount, supplyLines, supplySummary, supplyTime, typedQuantity, type SupplyItem, type SupplyRequest } from '@/lib/pos/supply-utils';
import { NoteRow } from '@/components/kitchen/EntryRows';
import { Card, Empty, KHeader, KScreen, LinkButton, Notice, PrimaryButton, SearchBox, SettingsGroup, SkeletonRows } from '@/components/kitchen/ui';
import { SupplyRequestRow, SupplyRequestSheet } from './SupplyRequestSheet';

/** What is being typed: a new request, or a change to one still waiting. `key` makes a retry save once. */
type Draft = { id: string | null; key: string; typed: Record<string, string>; note: string; start: string };

const newKey = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
const stamp = (typed: Record<string, string>, note: string): string => JSON.stringify([supplyLines(typed).sort((a, b) => a.itemId.localeCompare(b.itemId)), note.trim()]);
const draftOf = (request: SupplyRequest | null): Draft => {
  const typed = Object.fromEntries((request?.lines ?? []).map((l) => [l.itemId, String(l.qty)]));
  const note = request?.note ?? '';
  return { id: request?.id ?? null, key: newKey(), typed, note, start: stamp(typed, note) };
};

/** Task 346: a branch asks the Central Kitchen for what it needs, and sees what became of each request. */
export function SupplyScreen() {
  const [requests, setRequests] = useState<SupplyRequest[] | null>(null);
  const [items, setItems] = useState<SupplyItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const live = useRef(true);

  // The tab bar floats over the page: it steps aside while a request is typed, so Send is never under it.
  const { setTabBarHidden } = useUIContext();
  const typing = draft !== null;
  useEffect(() => {
    setTabBarHidden(typing);
    return () => setTabBarHidden(false);
  }, [typing, setTabBarHidden]);

  const load = useCallback(async (): Promise<void> => {
    setError(null);
    const res = await fetchMySupplyRequests();
    if (!live.current) return;
    if (res.error) setError(res.error);
    if (res.data) setRequests(res.data);
  }, []);
  // Looked at again each time the tab is shown: the kitchen may have answered.
  useFocusEffect(useCallback(() => { live.current = true; void load(); return () => { live.current = false; }; }, [load]));

  const open = (request: SupplyRequest | null): void => {
    setOpenId(null);
    setMessage(null);
    setError(null);
    setQuery('');
    setDraft(draftOf(request));
    void fetchSupplyItems().then((res) => {
      if (res.data) setItems(res.data);
      if (res.error) setError(res.error);
    });
  };

  const lines = draft ? supplyLines(draft.typed) : [];
  const changed = draft !== null && stamp(draft.typed, draft.note) !== draft.start;
  const leave = (): void => {
    const close = (): void => { setDraft(null); setError(null); };
    if (!changed) close();
    else confirmAction('Leave without sending?', 'What you typed here will be lost.', 'Leave', close);
  };

  const send = async (): Promise<void> => {
    if (!draft || busy || lines.length === 0) return;
    setBusy(true);
    setError(null);
    const res = await saveSupplyRequest({ id: draft.id, key: draft.key, note: draft.note, lines });
    setBusy(false);
    if (res.error) { setError(res.error); return; }
    setDraft(null);
    setMessage(draft.id ? 'Request updated' : 'Request sent to the kitchen');
    void load();
  };

  const cancel = (request: SupplyRequest): void => {
    confirmAction('Cancel this request?', 'The kitchen will no longer prepare it.', 'Cancel request', () => {
      void (async () => {
        setOpenId(null);
        const res = await cancelSupplyRequest(request.id);
        setMessage(res.error ? null : 'Request cancelled');
        await load();
        if (res.error) setError(res.error);
      })();
    });
  };

  const shown = useMemo(() => (items ?? []).filter((item) => matchesSearch(query, item.name)), [items, query]);
  const viewing = openId ? requests?.find((r) => r.id === openId) ?? null : null;

  if (draft) {
    const reason = lines.length === 0 ? 'Add a quantity' : undefined;
    return (
      <KeyboardAvoider>
        <KScreen scroll={false} footer={<PrimaryButton label={draft.id ? 'Save changes' : lines.length ? `Send request · ${supplyCount(lines.length)}` : 'Send request'}
          onPress={() => void send()} loading={busy} disabled={lines.length === 0 || (draft.id !== null && !changed)} reason={reason} />}>
          <View className="w-full max-w-[720px] flex-1 self-center">
            <FlatList<SupplyItem>
              data={shown}
              extraData={draft.typed}
              keyExtractor={(item) => item.id}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
              initialNumToRender={20}
              ListHeaderComponent={
                <View className="gap-2.5 pb-2.5">
                  <KHeader title={draft.id ? 'Change request' : 'New request'} onBack={leave} />
                  {error ? <Notice text={error} /> : null}
                  <SettingsGroup><NoteRow value={draft.note} onChange={(note) => setDraft((now) => (now ? { ...now, note } : now))} placeholder="Anything the kitchen should know" /></SettingsGroup>
                  <SearchBox value={query} onChange={setQuery} placeholder="Search items" />
                </View>
              }
              ListEmptyComponent={items === null ? (error ? null : <SkeletonRows count={6} label="Loading items" />) : <Empty title={query ? 'No item matches that' : 'The kitchen has no items yet'} />}
              renderItem={({ item, index }) => (
                <View className={`flex-row items-center gap-3 border-x border-b border-border-soft bg-surface-elevated px-3.5 py-1.5 ${index === 0 ? 'rounded-t-[18px] border-t' : ''} ${index === shown.length - 1 ? 'rounded-b-[18px]' : ''}`}>
                  <Text className="min-w-0 flex-1 text-[15px] font-bold text-text-primary">{item.name}</Text>
                  <View className="min-h-11 w-[116px] flex-row items-center gap-1.5 rounded-[10px] border border-border px-2.5">
                    <TextInput
                      value={draft.typed[item.id] ?? ''}
                      onChangeText={(value) => setDraft((now) => (now ? { ...now, typed: { ...now.typed, [item.id]: typedQuantity(value) } } : now))}
                      keyboardType="decimal-pad"
                      placeholder="0"
                      placeholderTextColor={colors.textSecondary}
                      accessibilityLabel={`Quantity of ${item.name} in ${item.unit}`}
                      className="min-w-0 flex-1 text-right text-base font-bold text-text-primary"
                      style={{ paddingVertical: 8, fontVariant: ['tabular-nums'] }}
                    />
                    <Text className="text-xs font-semibold text-text-secondary">{item.unit}</Text>
                  </View>
                </View>
              )}
            />
          </View>
        </KScreen>
      </KeyboardAvoider>
    );
  }

  return (
    <KScreen scroll={false}>
      <View className="w-full max-w-[720px] flex-1 self-center">
        <FlatList<SupplyRequest>
          data={requests ?? []}
          keyExtractor={(request) => request.id}
          // Room for the tab bar floating over the end of the list.
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 120 }}
          refreshing={false}
          onRefresh={() => void load()}
          ListHeaderComponent={
            <View className="pb-3">
              <KHeader title="Supply" />
              <PrimaryButton label="New request" icon={Plus} onPress={() => open(null)} />
              {message ? <Text accessibilityRole="alert" className="pt-2.5 text-sm font-semibold text-text-secondary">{message}</Text> : null}
              {error ? <Notice text={error} action={<LinkButton label="Try again" onPress={() => void load()} />} /> : null}
            </View>
          }
          ListEmptyComponent={requests === null ? (error ? null : <SkeletonRows count={4} height={62} label="Loading requests" />) : <Card><Empty title="No requests yet" body="What you ask the kitchen for will show here." /></Card>}
          renderItem={({ item, index }) => (
            <SupplyRequestRow first={index === 0} last={index === (requests?.length ?? 0) - 1} title={`${supplyCount(item.lines.length)} · ${supplyTime(item.createdAt)}`}
              subtitle={supplySummary(item)} status={item.status} onPress={() => setOpenId(item.id)} />
          )}
        />
      </View>
      <SupplyRequestSheet request={viewing} title="Your request" onClose={() => setOpenId(null)}>
        {viewing?.status === 'waiting' ? (
          <View className="mt-3 gap-1">
            <PrimaryButton label="Change" onPress={() => open(viewing)} />
            <Pressable accessibilityRole="button" accessibilityLabel="Cancel request" onPress={() => cancel(viewing)} className="min-h-11 items-center justify-center rounded-xl hover:bg-surface-tint">
              <Text className="text-sm font-bold text-text-secondary">Cancel request</Text>
            </Pressable>
          </View>
        ) : null}
      </SupplyRequestSheet>
    </KScreen>
  );
}
