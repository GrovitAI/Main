/**
 * Task 352: who shares an expense. Task 354: tick the branches and the bill divides equally among
 * them; type over any amount and the others share what is left. Underneath, what the branches pay
 * and what the kitchen keeps.
 */
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { Text, TextInput } from '@/components/ui/Typography';
import { colors, semantic } from '@/lib/pos/brand';
import { buzz } from '@/lib/pos/kitchen-haptics';
import { cleanTypedNumber, formatMoney } from '@/lib/pos/kitchen-utils';
import { choiceShares, kitchenKeeps, shareTotal, splitAmounts, type SplitChoice } from '@/lib/pos/kitchen-split-utils';
import { LinkButton, PrimaryButton, Sheet, Tick } from './ui';

const tabular = { fontVariant: ['tabular-nums' as const] };
const webNoOutline = Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {};

/** `amount` is the share as it stands; `typed` is set once someone has typed their own. */
function AmountBox({ name, amount, typed, onType, onLeft }: {
  name: string; amount: number; typed: string | undefined; onType: (v: string) => void; onLeft: () => void;
}) {
  const [focused, setFocused] = useState(false);
  const shown = typed !== undefined ? typed : amount > 0 ? String(amount) : '';
  return (
    <View className="h-11 w-[124px] flex-row items-center gap-1 rounded-[10px] bg-surface-elevated px-2.5"
      style={{ borderWidth: focused ? 2 : 1, borderColor: focused ? colors.primary : colors.border }}>
      <Text className="text-sm font-bold text-text-secondary">₹</Text>
      <TextInput
        value={shown}
        onChangeText={(t) => onType(cleanTypedNumber(t, 2))}
        onFocus={() => setFocused(true)}
        // A box emptied and left goes back to its equal part.
        onBlur={() => { setFocused(false); onLeft(); }}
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
  value: SplitChoice;
  onDone: (next: SplitChoice) => void;
}) {
  const [choice, setChoice] = useState<SplitChoice>(value);
  // Each opening starts from what the expense holds; closing without Done keeps it as it was.
  useEffect(() => { if (visible) setChoice(value); }, [visible, value]);

  const amounts = splitAmounts(bill, choice);
  const shares = choiceShares(bill, choice);
  const keeps = kitchenKeeps(bill, shares);
  const over = bill > 0 && keeps < 0;
  const changed = JSON.stringify(choice) !== JSON.stringify(value);

  const without = (fixed: SplitChoice['fixed'], id: string): SplitChoice['fixed'] => {
    const rest = { ...fixed };
    delete rest[id];
    return rest;
  };
  const toggle = (id: string): void => {
    buzz('select');
    setChoice((now) => {
      const on = !now.ticked.includes(id);
      // In the branches' own order, so the odd paisa always falls the same way.
      const ticked = branches.map((b) => b.id).filter((b) => (b === id ? on : now.ticked.includes(b)));
      return { ticked, fixed: on ? now.fixed : without(now.fixed, id) };
    });
  };

  return (
    <Sheet visible={visible} onClose={onClose} title="Split with branches" dirty={changed}>
      <View>
        {bill > 0 ? <Text className="pb-2 text-sm font-semibold text-text-secondary">Bill {formatMoney(bill)}</Text> : null}
        {branches.map((branch) => {
          const on = choice.ticked.includes(branch.id);
          return (
            <View key={branch.id} className="min-h-14 flex-row items-center gap-3 border-t border-border-soft py-1.5">
              <Pressable onPress={() => toggle(branch.id)} accessibilityRole="checkbox" aria-checked={on} accessibilityState={{ checked: on }} accessibilityLabel={branch.name}
                className="min-h-11 min-w-0 flex-1 flex-row items-center gap-3 rounded-lg active:opacity-60">
                <Tick on={on} />
                <Text className="min-w-0 flex-1 text-[15px] font-bold text-text-primary" numberOfLines={1}>{branch.name}</Text>
              </Pressable>
              {on ? (
                <AmountBox name={branch.name} amount={amounts[branch.id] ?? 0} typed={choice.fixed[branch.id]}
                  onType={(v) => setChoice((now) => ({ ...now, fixed: { ...now.fixed, [branch.id]: v } }))}
                  onLeft={() => setChoice((now) => (now.fixed[branch.id] === '' ? { ...now, fixed: without(now.fixed, branch.id) } : now))} />
              ) : null}
            </View>
          );
        })}
        {Object.keys(choice.fixed).length > 0 ? <View className="items-end"><LinkButton label="Split equally" onPress={() => setChoice((now) => ({ ...now, fixed: {} }))} /></View> : null}
        <View className="border-t border-border-soft pt-2">
          <Figure label="Branches pay" value={formatMoney(shareTotal(shares))} />
          {bill > 0 ? <Figure label={over ? 'More than the bill' : 'Kitchen keeps'} value={formatMoney(Math.abs(keeps))} danger={over} /> : null}
        </View>
        <View className="mt-3">
          <PrimaryButton label="Done" disabled={over} reason={over ? 'Shares are more than the bill' : undefined} onPress={() => onDone(choice)} />
        </View>
        {value.ticked.length > 0 ? <View className="mt-1 items-center"><LinkButton label="Remove split" onPress={() => onDone({ ticked: [], fixed: {} })} /></View> : null}
      </View>
    </Sheet>
  );
}
