import React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { semantic } from '@/lib/pos/brand';
import { formatQty } from '@/lib/pos/kitchen-utils';
import { SUPPLY_STATUS_LABELS, supplyTime, type SupplyRequest, type SupplyStatus } from '@/lib/pos/supply-utils';
import { Row, Sheet } from '@/components/kitchen/ui';

const TONES: Record<SupplyStatus, { color: string; background: string }> = {
  waiting: { color: semantic.warning, background: semantic.warningSoft },
  sent: { color: semantic.success, background: semantic.successSoft },
  declined: { color: semantic.danger, background: semantic.dangerSoft },
  cancelled: { color: semantic.neutral, background: semantic.neutralSoft },
};

function StatusPill({ status }: { status: SupplyStatus }) {
  return (
    <View className="rounded-full px-2 py-0.5" style={{ backgroundColor: TONES[status].background }}>
      <Text className="text-xs font-bold" style={{ color: TONES[status].color }}>{SUPPLY_STATUS_LABELS[status]}</Text>
    </View>
  );
}

/** One request in a list that reads as a single card. */
export function SupplyRequestRow({ title, subtitle, status, first, last, onPress }: {
  title: string; subtitle: string; status: SupplyStatus; first: boolean; last: boolean; onPress: () => void;
}) {
  return (
    <View className={`overflow-hidden border-x border-border-soft bg-surface-elevated px-3.5 ${first ? 'rounded-t-[18px] border-t' : ''} ${last ? 'rounded-b-[18px] border-b' : ''}`}>
      <View style={last ? { marginBottom: -1 } : undefined}>
        <Row title={title} subtitle={subtitle} tag={<StatusPill status={status} />} onPress={onPress} accessibilityLabel={`${title}, ${SUPPLY_STATUS_LABELS[status]}`} />
      </View>
    </View>
  );
}

/** What was asked for, line by line, with whatever can be done about it underneath. */
export function SupplyRequestSheet({ request, title, onClose, children }: {
  request: SupplyRequest | null; title: string; onClose: () => void; children?: React.ReactNode;
}) {
  return (
    <Sheet visible={request !== null} onClose={onClose} title={title}>
      {request ? (
        <View>
          <View className="flex-row items-center justify-between gap-3 pb-2">
            <Text className="min-w-0 flex-1 text-sm font-semibold text-text-secondary">{supplyTime(request.createdAt)} · {request.requestedBy}</Text>
            <StatusPill status={request.status} />
          </View>
          {request.lines.map((line) => (
            <View key={line.itemId} className="flex-row items-center justify-between gap-3 border-t border-border-soft py-2">
              <Text className="min-w-0 flex-1 text-[15px] font-semibold text-text-primary">{line.name}</Text>
              <Text className="text-[15px] font-extrabold text-text-primary" style={{ fontVariant: ['tabular-nums'] }}>{formatQty(line.qty, line.unit)}</Text>
            </View>
          ))}
          {request.note ? <Text className="border-t border-border-soft pt-2 text-sm text-text-secondary">{request.note}</Text> : null}
          {request.closedAt && request.status !== 'cancelled' ? <Text className="pt-2 text-xs text-text-secondary">{SUPPLY_STATUS_LABELS[request.status]} {supplyTime(request.closedAt)}{request.closedBy ? ` by ${request.closedBy}` : ''}</Text> : null}
          {children}
        </View>
      ) : null}
    </Sheet>
  );
}
