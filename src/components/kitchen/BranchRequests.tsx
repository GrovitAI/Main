import React, { useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Text } from '@/components/ui/Typography';
import { semantic } from '@/lib/pos/brand';
import { confirmAction } from '@/lib/pos/dialogs';
import { closeSupplyRequest, decideDelivery } from '@/lib/pos/supply-service';
import { differenceText, owesText, sentLines, type Delivery } from '@/lib/pos/delivery-utils';
import { supplyCount, supplySummary, supplyTime, type SupplyList, type SupplyRequest } from '@/lib/pos/supply-utils';
import { useKitchenAccess } from '@/lib/pos/use-kitchen-store';
import { ListHeading, SupplyRequestSheet, SupplyRow, requestPill } from '@/components/supply/SupplyRequestSheet';
import { QtyTable, type QtyColumn } from '@/components/supply/QtyTable';
import { Empty, KScreen, LinkButton, Notice, PrimaryButton, SkeletonRows, Sheet } from './ui';

type Item =
  | { kind: 'heading'; key: string; label: string }
  | { kind: 'difference'; key: string; delivery: Delivery; first: boolean; last: boolean }
  | { kind: 'request'; key: string; request: SupplyRequest; first: boolean; last: boolean };

const rows = (label: string, requests: readonly SupplyRequest[]): Item[] => (requests.length === 0 ? [] : [
  { kind: 'heading', key: label, label },
  ...requests.map((request, i): Item => ({ kind: 'request', key: request.id, request, first: i === 0, last: i === requests.length - 1 })),
]);

const differenceRows = (list: readonly Delivery[]): Item[] => (list.length === 0 ? [] : [
  { kind: 'heading', key: 'approve', label: `To approve · ${list.length}` },
  ...list.map((delivery, i): Item => ({ kind: 'difference', key: delivery.checkId ?? delivery.entryId, delivery, first: i === 0, last: i === list.length - 1 })),
]);

/** "Fresh cream 2 L short, Sugar 1 kg extra" */
const differenceSummary = (delivery: Delivery): string => sentLines(delivery)
  .flatMap((l) => { const gap = l.received === null ? null : differenceText(l.sent, l.received, l.unit); return gap ? [`${l.name} ${gap}`] : []; })
  .join(', ');

/**
 * Task 346: what the branches have asked for. Task 351: deliveries a branch says differ come first,
 * then what is still to send (oldest at the top), then the answered ones.
 */
export function BranchRequests({ header, list, differences, error, onReload, onDecided }: {
  header: React.ReactNode; list: SupplyList | null; differences: readonly Delivery[]; error: string | null; onReload: () => Promise<void>;
  /** An accepted difference changes stock and what the branch owes. */
  onDecided: () => void;
}) {
  const { can } = useKitchenAccess();
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const items = list ? [...differenceRows(differences), ...rows(`To send · ${list.waiting.length}`, list.waiting), ...rows('Answered', list.closed)] : [];
  const open = openId && list ? [...list.waiting, ...list.closed].find((r) => r.id === openId) ?? null : null;
  const [checkId, setCheckId] = useState<string | null>(null);
  const difference = checkId ? differences.find((d) => d.checkId === checkId) ?? null : null;
  const columns: QtyColumn[] = difference?.fromRequest ? ['asked', 'sent', 'received'] : ['sent', 'received'];
  const owes = difference ? owesText(difference.change) : null;

  const decideNow = async (id: string, accept: boolean): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    const res = await decideDelivery(id, accept);
    setBusy(false);
    setCheckId(null);
    setFailed(res.error);
    await onReload();
    if (!res.error && accept) onDecided();
  };
  const keep = (delivery: Delivery): void => {
    const id = delivery.checkId;
    if (!id) return;
    confirmAction('Keep it as sent?', `${delivery.outletName} will see that nothing was changed.`, 'Keep as sent', () => void decideNow(id, false));
  };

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
          renderItem={({ item }) => {
            if (item.kind === 'heading') return <ListHeading label={item.label} />;
            if (item.kind === 'difference') {
              return <SupplyRow first={item.first} last={item.last} title={`${item.delivery.outletName} · sent ${supplyTime(item.delivery.sentAt)}`}
                subtitle={differenceSummary(item.delivery)} onPress={() => setCheckId(item.delivery.checkId)} />;
            }
            return <SupplyRow first={item.first} last={item.last} title={`${item.request.outletName} · ${supplyCount(item.request.lines.length)}`}
              subtitle={`${supplyTime(item.request.createdAt)} · ${supplySummary(item.request)}`} pill={requestPill(item.request.status)} onPress={() => setOpenId(item.request.id)} />;
          }}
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
      <Sheet visible={difference !== null} onClose={() => setCheckId(null)} title={difference?.outletName ?? 'Difference'}>
        {difference ? (
          <View>
            <Text className="pb-3 text-sm font-semibold text-text-secondary">Sent {supplyTime(difference.sentAt)}{difference.checkedBy ? ` · checked by ${difference.checkedBy}` : ''}</Text>
            {difference.reason ? (
              <View className="mb-3 rounded-xl px-3 py-2.5" style={{ backgroundColor: semantic.warningSoft }}>
                <Text className="text-sm font-bold" style={{ color: semantic.warning }}>{difference.reason}</Text>
              </View>
            ) : null}
            <QtyTable columns={columns} rows={difference.lines} />
            {can('entries.send') && difference.checkId ? (
              <View className="mt-1 gap-1 border-t border-border-soft pt-3">
                {/* What accepting does, said beside the button that does it. */}
                <Text className="pb-1 text-center text-sm font-semibold text-text-secondary">{owes ? `${owes}. ` : ''}Stock follows what arrived.</Text>
                <PrimaryButton label="Accept" loading={busy} onPress={() => void decideNow(difference.checkId ?? '', true)} />
                <Pressable accessibilityRole="button" accessibilityLabel="Keep as sent" onPress={() => keep(difference)} disabled={busy} className="min-h-11 items-center justify-center rounded-xl hover:bg-surface-tint">
                  <Text className="text-sm font-bold text-text-secondary">Keep as sent</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        ) : null}
      </Sheet>
    </KScreen>
  );
}
