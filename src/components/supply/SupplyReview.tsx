import React from 'react';
import { FlatList, View } from 'react-native';
import { Text } from '@/components/ui/Typography';
import type { CardLine } from '@/lib/pos/delivery-utils';
import { supplyCount } from '@/lib/pos/supply-utils';
import { KHeader, KScreen, Notice, PrimaryButton } from '@/components/kitchen/ui';

/**
 * Task 371: what is about to go to the kitchen, read through once before it does. The back arrow
 * returns to the quantities; nothing is sent until the button here is pressed.
 */
export function SupplyReview({ lines, note, changing, busy, error, onBack, onSend }: {
  lines: readonly CardLine[];
  note: string;
  changing: boolean;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSend: () => void;
}) {
  return (
    <KScreen scroll={false} footer={<PrimaryButton label={changing ? 'Save changes' : 'Send request'} onPress={onSend} loading={busy} />}>
      <View className="w-full max-w-[720px] flex-1 self-center">
        <FlatList<CardLine>
          data={lines}
          keyExtractor={(line) => line.name}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
          ListHeaderComponent={
            <View className="gap-2.5 pb-2.5">
              <KHeader title={changing ? 'Check your changes' : 'Check your request'} subtitle={supplyCount(lines.length)} onBack={onBack} />
              {error ? <Notice text={error} /> : null}
            </View>
          }
          renderItem={({ item, index }) => (
            <View className={`flex-row items-center gap-3 border-x border-b border-border-soft bg-surface-elevated px-3.5 py-3 ${index === 0 ? 'rounded-t-[18px] border-t' : ''} ${index === lines.length - 1 ? 'rounded-b-[18px]' : ''}`}>
              <Text className="min-w-0 flex-1 text-[15px] font-bold text-text-primary">{item.name}</Text>
              <Text className="text-[15px] font-extrabold text-text-primary" style={{ fontVariant: ['tabular-nums'] }}>{item.value}</Text>
            </View>
          )}
          ListFooterComponent={note.trim() ? (
            <View className="mt-2.5 rounded-[18px] border border-border-soft bg-surface-elevated px-3.5 py-3">
              <Text className="text-xs font-bold text-text-secondary">Note</Text>
              <Text className="mt-0.5 text-[15px] text-text-primary">{note.trim()}</Text>
            </View>
          ) : null}
        />
      </View>
    </KScreen>
  );
}
