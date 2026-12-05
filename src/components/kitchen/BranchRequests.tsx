import React, { useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Text } from '@/components/ui/Typography';
import { confirmAction } from '@/lib/pos/dialogs';
import { closeSupplyRequest } from '@/lib/pos/supply-service';
import { supplyCount, supplySummary, supplyTime, type SupplyList, type SupplyRequest } from '@/lib/pos/supply-utils';
import { useKitchenAccess } from '@/lib/pos/use-kitchen-store';
import { SupplyRequestRow, SupplyRequestSheet } from '@/components/supply/SupplyRequestSheet';
import { Empty, KScreen, LinkButton, Notice, PrimaryButton, SkeletonRows } from './ui';

type Item =
  | { kind: 'heading'; key: string; label: string }
  | { kind: 'request'; key: string; request: SupplyRequest; first: boolean; last: boolean };

const rows = (label: string, requests: readonly SupplyRequest[]): Item[] => (requests.length === 0 ? [] : [
  { kind: 'heading', key: label, label },
  ...requests.map((request, i): Item => ({ kind: 'request', key: request.id, request, first: i === 0, last: i === requests.length - 1 })),
]);

/** Task 346: what the branches have asked for. Waiting first, oldest at the top; answered ones below. */
export function BranchRequests({ header, list, error, onReload }: {
  header: React.ReactNode; list: SupplyList | null; error: string | null; onReload: () => Promise<void>;
}) {
  const { can } = useKitchenAccess();
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const items = list ? [...rows(`Waiting · ${list.waiting.length}`, list.waiting), ...rows('Answered', list.closed)] : [];
  const open = openId && list ? [...list.waiting, ...list.closed].find((r) => r.id === openId) ?? null : null;

  const declineNow = async (request: SupplyRequest): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    const res = await closeSupplyRequest(request.id, 'declined');
    setBusy(false);
    setOpenId(null);
    setFailed(res.error);
    await onReload();
  };
  const decline = (request: SupplyRequest): void => {
    confirmAction('Decline this request?', `${request.outletName} will see it as declined.`, 'Decline', () => void declineNow(request));
  };
  // Task 350: sending is how a request is answered; the Send slip marks it sent when it saves.
  const send = (request: SupplyRequest): void => {
    setOpenId(null);
    router.push({ pathname: '/central-kitchen/send', params: { request: request.id } });
  };

  return (
    <KScreen scroll={false}>
      <View className="w-full max-w-[1120px] flex-1 self-center">
        <FlatList<Item>
          data={items}
          keyExtractor={(item) => item.key}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
          refreshing={false}
          onRefresh={() => void onReload()}
          ListHeaderComponent={
            <View>
              {header}
              {error ? <Notice text={error} action={<LinkButton label="Try again" onPress={() => void onReload()} />} /> : null}
              {failed ? <Notice text={failed} /> : null}
            </View>
          }
          ListEmptyComponent={list === null ? (error ? null : <View className="pt-3"><SkeletonRows count={4} height={58} label="Loading requests" /></View>) : <Empty title="No requests yet" body="What the branches ask for will show here." />}
          renderItem={({ item }) => item.kind === 'heading'
            ? <Text accessibilityRole="header" className="px-1 pb-2 pt-4 text-xs font-extrabold uppercase tracking-wide text-text-secondary">{item.label}</Text>
            : <SupplyRequestRow first={item.first} last={item.last} title={`${item.request.outletName} · ${supplyCount(item.request.lines.length)}`}
              subtitle={`${supplyTime(item.request.createdAt)} · ${supplySummary(item.request)}`} status={item.request.status} onPress={() => setOpenId(item.request.id)} />}
        />
      </View>
      <SupplyRequestSheet request={open} title={open?.outletName ?? 'Request'} onClose={() => setOpenId(null)}>
        {open?.status === 'waiting' && can('entries.send') ? (
          <View className="mt-3 gap-1">
            <PrimaryButton label="Send" onPress={() => send(open)} disabled={busy} />
            <Pressable accessibilityRole="button" accessibilityLabel="Decline request" onPress={() => decline(open)} disabled={busy} className="min-h-11 items-center justify-center rounded-xl hover:bg-surface-tint">
              <Text className="text-sm font-bold text-text-secondary">Decline</Text>
            </Pressable>
          </View>
        ) : null}
      </SupplyRequestSheet>
    </KScreen>
  );
}
