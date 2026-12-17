import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { router } from 'expo-router';
import { Text } from '@/components/ui/Typography';
import { semantic } from '@/lib/pos/brand';
import { confirmAction } from '@/lib/pos/dialogs';
import { acceptSupplyRequest, closeSupplyRequest, decideDelivery } from '@/lib/pos/supply-service';
import { differenceText, owesText, sentLines, type CardLine, type Delivery } from '@/lib/pos/delivery-utils';
import { changedSinceAsked, isPreparing, requestLines, requestOfDelivery, requestRef, supplyCount, supplyTime, type SupplyList, type SupplyRequest } from '@/lib/pos/supply-utils';
import { useKitchenAccess, useKitchenStore } from '@/lib/pos/use-kitchen-store';
import { ListHeading, QuietAction, SupplyCard, SupplyRequestSheet, requestPill } from '@/components/supply/SupplyRequestSheet';
import { QtyTable, type QtyColumn } from '@/components/supply/QtyTable';
import { Empty, KScreen, LinkButton, Notice, PrimaryButton, SkeletonRows, Sheet } from './ui';

type Item =
  | { kind: 'heading'; key: string; label: string }
  | { kind: 'difference'; key: string; delivery: Delivery }
  | { kind: 'request'; key: string; request: SupplyRequest };

const rows = (label: string, requests: readonly SupplyRequest[]): Item[] => (requests.length === 0 ? [] : [
  { kind: 'heading', key: label, label },
  ...requests.map((request): Item => ({ kind: 'request', key: request.id, request })),
]);

const differenceRows = (list: readonly Delivery[]): Item[] => (list.length === 0 ? [] : [
  { kind: 'heading', key: 'approve', label: `To approve · ${list.length}` },
  ...list.map((delivery): Item => ({ kind: 'difference', key: delivery.checkId ?? delivery.entryId, delivery })),
]);

/** Only the items that differ: "Fresh cream" against "2 L short". */
const differenceLines = (delivery: Delivery): CardLine[] => sentLines(delivery)
  .flatMap((l) => { const gap = l.received === null ? null : differenceText(l.sent, l.received, l.unit); return gap ? [{ name: l.name, value: gap, warn: true }] : []; });

/**
 * Task 346: what the branches have asked for. Task 351: deliveries a branch says differ come first,
 * then what is still to send (oldest at the top), then the answered ones. Task 359: a request the
 * kitchen has accepted sits under Preparing until it goes.
 */
export function BranchRequests({ header, list, differences, error, onReload, onDecided }: {
  header: React.ReactNode; list: SupplyList | null; differences: readonly Delivery[]; error: string | null; onReload: () => Promise<void>;
  /** An accepted difference changes stock and what the branch owes. */
  onDecided: () => void;
}) {
  const { can, canFix, isLocked, isOwner } = useKitchenAccess();
  const entries = useKitchenStore((s) => s.entries);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const preparing = list?.waiting.filter(isPreparing) ?? [];
  const toSend = list?.waiting.filter((r) => !isPreparing(r)) ?? [];
  const items = list ? [...differenceRows(differences), ...rows(`Preparing · ${preparing.length}`, preparing), ...rows(`To send · ${toSend.length}`, toSend), ...rows('Answered', list.closed)] : [];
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
  const accept = async (request: SupplyRequest): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    const res = await acceptSupplyRequest(request.id, request.updatedAt ?? null);
    setBusy(false);
    setOpenId(null);
    setFailed(res.error);
    await onReload();
  };
  // The send behind an answered request, when this login may still correct it.
  const sent = open?.status === 'sent' && open.delivery ? entries.find((e) => e.id === open.delivery?.entryId && e.voided_at === null) ?? null : null;
  const correctable = sent !== null && (isOwner || (canFix(sent) && !isLocked(sent.entry_date)));
  const correct = (entryId: string): void => {
    setOpenId(null);
    router.push({ pathname: '/central-kitchen/send', params: { edit: entryId } });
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
              return <SupplyCard title={item.delivery.outletName} meta={[requestRef(requestOfDelivery(list ? [...list.waiting, ...list.closed] : [], item.delivery.entryId)) || null, `Sent ${supplyTime(item.delivery.sentAt)}`].filter(Boolean).join(' · ')}
                lines={differenceLines(item.delivery)} onPress={() => setCheckId(item.delivery.checkId)} />;
            }
            return <SupplyCard title={item.request.outletName} meta={[requestRef(item.request) || null, supplyCount(item.request.lines.length), `asked ${supplyTime(item.request.createdAt)}`].filter(Boolean).join(' · ')}
              lines={requestLines(item.request)} pill={requestPill(item.request)}
              flag={changedSinceAsked(item.request) ? `Changed ${supplyTime(changedSinceAsked(item.request) ?? '')}` : null} onPress={() => setOpenId(item.request.id)} />;
          }}
        />
      </View>
      <SupplyRequestSheet request={open} title={open?.outletName ?? 'Request'} onClose={() => setOpenId(null)}>
        {open?.status === 'waiting' && can('entries.send') ? (
          <View className="mt-3 gap-1">
            {isPreparing(open) ? <PrimaryButton label="Send" onPress={() => send(open)} disabled={busy} /> : (
              <>
                <PrimaryButton label="Accept order" onPress={() => void accept(open)} loading={busy} />
                <View className="items-center"><LinkButton label="Send now" onPress={() => send(open)} /></View>
              </>
            )}
            <QuietAction label="Decline" accessibilityLabel="Decline request" onPress={() => decline(open)} disabled={busy} />
          </View>
        ) : null}
        {sent && correctable ? <View className="mt-3"><PrimaryButton label="Edit what was sent" onPress={() => correct(sent.id)} /></View> : null}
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
                <QuietAction label="Keep as sent" onPress={() => keep(difference)} disabled={busy} />
              </View>
            ) : null}
          </View>
        ) : null}
      </Sheet>
    </KScreen>
  );
}
