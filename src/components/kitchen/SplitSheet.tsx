/**
 * Task 352: who shares an expense. One box per branch, empty until typed; underneath, what the
 * branches pay and what the kitchen keeps, so the two always read against the bill.
 */
import React, { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { Text, TextInput } from '@/components/ui/Typography';
import { colors, semantic } from '@/lib/pos/brand';
import { cleanTypedNumber, formatMoney } from '@/lib/pos/kitchen-utils';
import { kitchenKeeps, shareTotal, typedShares } from '@/lib/pos/kitchen-split-utils';
import { LinkButton, PrimaryButton, Sheet } from './ui';

const tabular = { fontVariant: ['tabular-nums' as const] };
const webNoOutline = Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {};

function AmountBox({ name, value, onChange }: { name: string; value: string; onChange: (v: string) => void }) {
  const [focused, setFocused] = useState(false);
  return (
    <View className="h-11 w-[124px] flex-row items-center gap-1 rounded-[10px] bg-surface-elevated px-2.5"
      style={{ borderWidth: focused ? 2 : 1, borderColor: focused ? colors.primary : colors.border }}>
      <Text className="text-sm font-bold text-text-secondary">₹</Text>
      <TextInput
        value={value}
        onChangeText={(t) => onChange(cleanTypedNumber(t, 2))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        selectTextOnFocus
        keyboardType="decimal-pad"
        inputMode="decimal"
        placeholder="0"
        placeholderTextColor={colors.textSecondary}
        accessibilityLabel={`${name} share`}
        className="min-w-0 flex-1"
        style={{ padding: 0, textAlign: 'right', fontSize: 16, fontWeight: '700', color: colors.textPrimary, ...tabular, ...webNoOutline }}
      />
    </View>
  );
}

function Figure({ label, value, danger = false }: { label: string; value: string; danger?: boolean }) {
  return (
    <View className="flex-row items-baseline justify-between gap-3 py-1">
      <Text className="text-sm font-semibold" style={{ color: danger ? semantic.danger : colors.textSecondary }}>{label}</Text>
      <Text className="text-base font-extrabold" style={[{ color: danger ? semantic.danger : colors.textPrimary }, tabular]}>{value}</Text>
    </View>
  );
}

export function SplitSheet({ visible, onClose, branches, bill, value, onDone }: {
  visible: boolean;
  onClose: () => void;
  branches: readonly { id: string; name: string }[];
  /** The expense's amount; zero while it is not typed yet. */
  bill: number;
  value: Readonly<Record<string, string>>;
  onDone: (next: Record<string, string>) => void;
}) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  // Each opening starts from what the expense holds; closing without Done keeps it as it was.
  useEffect(() => { if (visible) setTyped({ ...value }); }, [visible, value]);

  const shares = typedShares(typed);
  const keeps = kitchenKeeps(bill, shares);
  const over = bill > 0 && keeps < 0;
  const changed = branches.some((b) => (typed[b.id] ?? '') !== (value[b.id] ?? ''));

  return (
    <Sheet visible={visible} onClose={onClose} title="Split with branches" dirty={changed}>
      <View>
        {bill > 0 ? <Text className="pb-2 text-sm font-semibold text-text-secondary">Bill {formatMoney(bill)}</Text> : null}
        {branches.map((branch) => (
          <View key={branch.id} className="min-h-14 flex-row items-center gap-3 border-t border-border-soft py-1.5">
            <Text className="min-w-0 flex-1 text-[15px] font-bold text-text-primary" numberOfLines={1}>{branch.name}</Text>
            <AmountBox name={branch.name} value={typed[branch.id] ?? ''} onChange={(v) => setTyped((now) => ({ ...now, [branch.id]: v }))} />
          </View>
        ))}
        <View className="border-t border-border-soft pt-2">
          <Figure label="Branches pay" value={formatMoney(shareTotal(shares))} />
          {bill > 0 ? <Figure label={over ? 'More than the bill' : 'Kitchen keeps'} value={formatMoney(Math.abs(keeps))} danger={over} /> : null}
        </View>
        <View className="mt-3">
          <PrimaryButton label="Done" disabled={over} reason={over ? 'Shares are more than the bill' : undefined}
            onPress={() => { onDone(Object.fromEntries(shares.map((s) => [s.party_id, typed[s.party_id] ?? '']))); }} />
        </View>
        {Object.keys(value).length > 0 ? <View className="mt-1 items-center"><LinkButton label="Remove split" onPress={() => onDone({})} /></View> : null}
      </View>
    </Sheet>
  );
}
