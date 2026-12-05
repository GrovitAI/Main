/**
 * Task 351: the branch checks a delivery. Each item shows what was sent beside a box for what
 * arrived, which starts at the sent figure. All the same is recorded as received; anything
 * different needs a reason and goes to the kitchen to approve.
 */
import React, { useState } from 'react';
import { FlatList, Platform, View } from 'react-native';
import { Text, TextInput } from '@/components/ui/Typography';
import { KeyboardAvoider } from '@/components/ui/KeyboardAvoider';
import { colors, semantic } from '@/lib/pos/brand';
import { confirmAction } from '@/lib/pos/dialogs';
import { cleanTypedNumber, formatQty } from '@/lib/pos/kitchen-utils';
import { differenceText, readReceived, sentLines, startReceived, type Delivery, type DeliveryLine } from '@/lib/pos/delivery-utils';
import { supplyTime } from '@/lib/pos/supply-utils';
import { saveDeliveryCheck } from '@/lib/pos/supply-service';
import { Field, KHeader, KScreen, Notice, PrimaryButton, Reveal, TextField } from '@/components/kitchen/ui';
import { FIGURE_WIDTH, TableHead } from './QtyTable';

const BOX_WIDTH = 100;
const tabular = { fontVariant: ['tabular-nums' as const] };
const webNoOutline = Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {};

function ReceivedBox({ line, value, differs, onChange }: { line: DeliveryLine; value: string; differs: boolean; onChange: (v: string) => void }) {
  const [focused, setFocused] = useState(false);
  return (
    <View className="h-11 justify-center rounded-[10px] px-2.5"
      style={{ width: BOX_WIDTH, borderWidth: focused ? 2 : 1, borderColor: focused ? colors.primary : differs ? semantic.warning : colors.border, backgroundColor: differs ? semantic.warningSoft : colors.surfaceElevated }}>
      <TextInput
        value={value}
        onChangeText={(t) => onChange(cleanTypedNumber(t, line.unit === 'pcs' ? 0 : 3))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        selectTextOnFocus
        keyboardType="decimal-pad"
        inputMode="decimal"
        placeholder="0"
        placeholderTextColor={colors.textSecondary}
        accessibilityLabel={`${line.name} received in ${line.unit}`}
        style={{ padding: 0, textAlign: 'right', fontSize: 16, fontWeight: '700', color: colors.textPrimary, ...tabular, ...webNoOutline }}
      />
    </View>
  );
}

export function DeliveryCheck({ delivery, onClose, onSaved }: { delivery: Delivery; onClose: () => void; onSaved: (saved: Delivery) => void }) {
  const [typed, setTyped] = useState(() => startReceived(delivery));
  const [reason, setReason] = useState(delivery.reason ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = startReceived(delivery);
  const changed = reason.trim() !== (delivery.reason ?? '') || Object.keys(start).some((id) => Number(typed[id] || NaN) !== Number(start[id]));
  const read = readReceived(delivery, typed);
  const why = read.blank ? `Enter what arrived of ${read.blank}` : read.differs && !reason.trim() ? 'Say why it is different' : undefined;
  // A delivery already checked is saved again only once something has changed.
  const nothingNew = delivery.status !== 'unchecked' && !changed;

  const leave = (): void => {
    if (!changed) onClose();
    else confirmAction('Leave without saving?', 'What you typed here will be lost.', 'Leave', onClose);
  };
  const save = async (): Promise<void> => {
    if (busy || why || nothingNew) return;
    setBusy(true);
    setError(null);
    const res = await saveDeliveryCheck(delivery.entryId, read.lines, read.differs ? reason : '');
    setBusy(false);
    if (res.error || !res.data) { setError(res.error ?? 'Unable to save. Refresh before trying again.'); return; }
    onSaved(res.data);
  };

  const lines = sentLines(delivery);
  return (
    <KeyboardAvoider>
      <KScreen scroll={false} footer={<PrimaryButton label={read.differs ? 'Send to kitchen' : 'All received'} onPress={() => void save()} loading={busy}
        disabled={why !== undefined || nothingNew} reason={why} />}>
        <View className="w-full max-w-[720px] flex-1 self-center">
          <FlatList<(typeof lines)[number]>
            data={lines}
            extraData={typed}
            keyExtractor={(line) => line.itemId}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
            ListHeaderComponent={
              <View>
                <KHeader title="Check delivery" subtitle={`Sent ${supplyTime(delivery.sentAt)}`} onBack={leave} />
                {error ? <Notice text={error} /> : null}
                <View className="rounded-t-[18px] border border-border-soft bg-surface-elevated px-3.5 pt-3">
                  <TableHead columns={['Sent', 'Received']} lastWidth={BOX_WIDTH} />
                </View>
              </View>
            }
            renderItem={({ item, index }) => {
              const value = typed[item.itemId] ?? '';
              const gap = value === '' ? null : differenceText(item.sent, Number(value), item.unit);
              return (
                <View className={`flex-row items-center gap-2 border-x border-t border-border-soft bg-surface-elevated px-3.5 py-2 ${index === lines.length - 1 ? 'rounded-b-[18px] border-b' : ''}`}>
                  <View className="min-w-0 flex-1">
                    <Text className="text-[15px] font-semibold leading-5 text-text-primary">{item.name}</Text>
                    <Text className="text-xs text-text-secondary">
                      {item.unit}{gap ? <Text className="text-xs font-extrabold" style={{ color: semantic.warning }}> · {gap}</Text> : null}
                    </Text>
                  </View>
                  <Text className="text-right text-[15px] font-semibold text-text-secondary" style={{ width: FIGURE_WIDTH, ...tabular }}>
                    {formatQty(item.sent, item.unit).replace(new RegExp(`\\s*${item.unit}$`), '')}
                  </Text>
                  <ReceivedBox line={item} value={value} differs={gap !== null} onChange={(v) => setTyped((now) => ({ ...now, [item.itemId]: v }))} />
                </View>
              );
            }}
            ListFooterComponent={
              <Reveal open={read.differs}>
                <View className="pt-3">
                  <Field label="Why is it different?">
                    <TextField label="Why is it different?" value={reason} onChange={(v) => setReason(v.slice(0, 200))} placeholder="Short in the box, spilt, not packed" />
                  </Field>
                </View>
              </Reveal>
            }
          />
        </View>
      </KScreen>
    </KeyboardAvoider>
  );
}
