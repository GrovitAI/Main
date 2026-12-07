import React from 'react';
import { Pressable, View } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { colors, semantic } from '@/lib/pos/brand';
import { SUPPLY_STATUS_LABELS, changedNote, isPreparing, supplyTime, type SupplyRequest } from '@/lib/pos/supply-utils';
import { DELIVERY_LABELS, type DeliveryStatus } from '@/lib/pos/delivery-utils';
import { Row, Sheet } from '@/components/kitchen/ui';
import { QtyTable, type QtyColumn } from './QtyTable';

export type Pill = { label: string; color: string; background: string };

const tone = (label: string, color: string, background: string): Pill => ({ label, color, background });

export const requestPill = (request: Pick<SupplyRequest, 'status' | 'acceptedAt'>): Pill => (isPreparing(request) ? tone('Preparing', colors.primary, colors.accentSoft) : {
  waiting: tone(SUPPLY_STATUS_LABELS.waiting, semantic.warning, semantic.warningSoft),
  sent: tone(SUPPLY_STATUS_LABELS.sent, semantic.success, semantic.successSoft),
  declined: tone(SUPPLY_STATUS_LABELS.declined, semantic.danger, semantic.dangerSoft),
  cancelled: tone(SUPPLY_STATUS_LABELS.cancelled, semantic.neutral, semantic.neutralSoft),
}[request.status]);

export const deliveryPill = (status: DeliveryStatus): Pill => ({
  unchecked: tone(DELIVERY_LABELS.unchecked, colors.primary, colors.accentSoft),
  matched: tone(DELIVERY_LABELS.matched, semantic.success, semantic.successSoft),
  waiting: tone(DELIVERY_LABELS.waiting, semantic.warning, semantic.warningSoft),
  accepted: tone(DELIVERY_LABELS.accepted, semantic.success, semantic.successSoft),
  rejected: tone(DELIVERY_LABELS.rejected, semantic.neutral, semantic.neutralSoft),
}[status]);

export function StatusPill({ pill }: { pill: Pill }) {
  return (
    <View className="rounded-full px-2 py-0.5" style={{ backgroundColor: pill.background }}>
      <Text className="text-xs font-bold" style={{ color: pill.color }}>{pill.label}</Text>
    </View>
  );
}

/** One request or delivery in a list that reads as a single card. */
export function SupplyRow({ title, subtitle, pill, flag, first, last, onPress }: {
  title: string; subtitle: string; pill?: Pill; flag?: string | null; first: boolean; last: boolean; onPress: () => void;
}) {
  return (
    <View className={`overflow-hidden border-x border-border-soft bg-surface-elevated px-3.5 ${first ? 'rounded-t-[18px] border-t' : ''} ${last ? 'rounded-b-[18px] border-b' : ''}`}>
      <View style={last ? { marginBottom: -1 } : undefined}>
        <Row title={title} subtitle={subtitle} flag={flag ?? undefined} tag={pill ? <StatusPill pill={pill} /> : undefined} onPress={onPress}
          accessibilityLabel={[title, pill?.label, flag].filter(Boolean).join(', ')} />
      </View>
    </View>
  );
}

/** The quieter choice under a sheet's main one: Decline, Cancel request, Back to the slip. */
export function QuietAction({ label, onPress, disabled, accessibilityLabel }: { label: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} onPress={onPress} disabled={disabled} className="min-h-11 items-center justify-center rounded-xl hover:bg-surface-tint">
      <Text className="text-sm font-bold text-text-secondary">{label}</Text>
    </Pressable>
  );
}

/** Section name above a card of rows, the same on the branch's side and the kitchen's. */
export function ListHeading({ label }: { label: string }) {
  return <Text accessibilityRole="header" className="px-1 pb-2 pt-4 text-xs font-extrabold uppercase tracking-wide text-text-secondary">{label}</Text>;
}

/** What was asked for and, once it has gone, what went and what arrived, with what can be done underneath. */
export function SupplyRequestSheet({ request, title, onClose, children }: {
  request: SupplyRequest | null; title: string; onClose: () => void; children?: React.ReactNode;
}) {
  const delivery = request?.status === 'sent' ? request.delivery ?? null : null;
  const columns: QtyColumn[] = !delivery ? ['asked'] : delivery.status === 'unchecked' ? ['asked', 'sent'] : ['asked', 'sent', 'received'];
  return (
    <Sheet visible={request !== null} onClose={onClose} title={title}>
      {request ? (
        <View>
          <View className="flex-row items-center justify-between gap-3 pb-3">
            <Text className="min-w-0 flex-1 text-sm font-semibold text-text-secondary">{supplyTime(request.createdAt)} · {request.requestedBy}</Text>
            <StatusPill pill={requestPill(request)} />
          </View>
          <QtyTable columns={columns} rows={delivery ? delivery.lines : request.lines.map((l) => ({ itemId: l.itemId, name: l.name, unit: l.unit, asked: l.qty }))} />
          {request.note ? <Text className="border-t border-border-soft pt-2 text-sm text-text-secondary">{request.note}</Text> : null}
          {delivery?.reason ? <Text className="border-t border-border-soft pt-2 text-sm text-text-secondary">Difference: {delivery.reason}</Text> : null}
          {isPreparing(request) && request.acceptedAt ? <Text className="border-t border-border-soft pt-2 text-xs text-text-secondary">Accepted {supplyTime(request.acceptedAt)}{request.acceptedBy ? ` by ${request.acceptedBy}` : ''}</Text> : null}
          {delivery && changedNote(delivery) ? <Text className="pt-2 text-xs font-extrabold" style={{ color: semantic.warning }}>{changedNote(delivery)}</Text> : null}
          {request.closedAt && request.status !== 'cancelled' ? <Text className="pt-2 text-xs text-text-secondary">{SUPPLY_STATUS_LABELS[request.status]} {supplyTime(request.closedAt)}{request.closedBy ? ` by ${request.closedBy}` : ''}</Text> : null}
          {delivery && delivery.status !== 'unchecked' ? <Text className="pt-1 text-xs text-text-secondary">{DELIVERY_LABELS[delivery.status]}{delivery.decidedBy ? ` by ${delivery.decidedBy}` : delivery.checkedBy ? ` · checked by ${delivery.checkedBy}` : ''}</Text> : null}
          {children}
        </View>
      ) : null}
    </Sheet>
  );
}
