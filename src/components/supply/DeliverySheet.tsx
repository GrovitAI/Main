import React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { DELIVERY_LABELS, type Delivery } from '@/lib/pos/delivery-utils';
import { supplyTime } from '@/lib/pos/supply-utils';
import { LinkButton, Sheet } from '@/components/kitchen/ui';
import { QtyTable, type QtyColumn } from './QtyTable';
import { StatusPill, deliveryPill } from './SupplyRequestSheet';

/** Task 351: a delivery the branch has already checked. Asked shows only when it answered a request. */
export function DeliverySheet({ delivery, onClose, onChange }: { delivery: Delivery | null; onClose: () => void; onChange: (delivery: Delivery) => void }) {
  const columns: QtyColumn[] = delivery?.fromRequest ? ['asked', 'sent', 'received'] : ['sent', 'received'];
  // Open until the kitchen decides: a mistake in the count can still be put right.
  const open = delivery?.status === 'matched' || delivery?.status === 'waiting';
  return (
    <Sheet visible={delivery !== null} onClose={onClose} title="Delivery">
      {delivery ? (
        <View>
          <View className="flex-row items-center justify-between gap-3 pb-3">
            <Text className="min-w-0 flex-1 text-sm font-semibold text-text-secondary">Sent {supplyTime(delivery.sentAt)}</Text>
            <StatusPill pill={deliveryPill(delivery.status)} />
          </View>
          <QtyTable columns={columns} rows={delivery.lines} />
          {delivery.reason ? <Text className="border-t border-border-soft pt-2 text-sm text-text-secondary">Difference: {delivery.reason}</Text> : null}
          {delivery.checkedAt ? <Text className="pt-2 text-xs text-text-secondary">Checked {supplyTime(delivery.checkedAt)}{delivery.checkedBy ? ` by ${delivery.checkedBy}` : ''}</Text> : null}
          {delivery.decidedAt ? <Text className="pt-1 text-xs text-text-secondary">{DELIVERY_LABELS[delivery.status]} {supplyTime(delivery.decidedAt)}{delivery.decidedBy ? ` by ${delivery.decidedBy}` : ''}</Text> : null}
          {open ? <View className="items-center pt-2"><LinkButton label="Change what arrived" onPress={() => onChange(delivery)} /></View> : null}
        </View>
      ) : null}
    </Sheet>
  );
}
