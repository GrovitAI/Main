import React, { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { Text } from '@/components/ui/Typography';
import { colors } from '@/lib/pos/brand';
import { formatMoney } from '@/lib/pos/kitchen-utils';
import { kitchenMonthLabel, kitchenToday, shiftKitchenMonth } from '@/lib/pos/kitchen-analytics-utils';
import { printKitchenStatement } from '@/lib/pos/kitchen-invoice-export';
import { firstStatementMonth, isEmptyStatement, monthStatement, statementBalance, statementClosingLabel } from '@/lib/pos/kitchen-statement-utils';
import { kitchenBranch } from '@/lib/pos/kitchen-service';
import type { KitchenEntry, KitchenItem, KitchenParty } from '@/lib/pos/kitchen-types';
import { LinkButton, Notice, PrimaryButton, Sheet, SkeletonRows } from './ui';

type Props = {
  visible: boolean;
  onClose: () => void;
  party: KitchenParty;
  /** All of this name's entries; null until they have loaded. */
  entries: readonly KitchenEntry[] | null;
  error: string | null;
  onRetry: () => void;
  itemsById: ReadonlyMap<string, KitchenItem>;
};

const arrow = 'min-h-11 min-w-11 items-center justify-center rounded-xl hover:bg-accent-soft active:bg-accent-soft';

function Line({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <View className={'flex-row items-center justify-between gap-3 py-2 ' + (strong ? 'border-t border-border' : '')}>
      <Text className={strong ? 'text-[15px] font-extrabold text-text-primary' : 'text-sm font-semibold text-text-secondary'}>{label}</Text>
      <Text className={strong ? 'text-lg font-extrabold text-text-primary' : 'text-sm font-bold text-text-primary'} style={{ fontVariant: ['tabular-nums'] }}>{value}</Text>
    </View>
  );
}

/** Task 343: pick a month, see what it adds up to, and send it as a PDF. */
export function ShareStatementSheet({ visible, onClose, party, entries, error, onRetry, itemsById }: Props) {
  const today = kitchenToday();
  const current = today.slice(0, 7);
  const [month, setMonth] = useState(current);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Nothing is remembered: every opening starts on this month.
  useEffect(() => { if (visible) { setMonth(kitchenToday().slice(0, 7)); setFailed(null); } }, [visible, party.id]);

  const first = useMemo(() => (entries ? firstStatementMonth(entries, party, today) : current), [entries, party, today, current]);
  const statement = useMemo(() => (entries ? monthStatement(entries, party, itemsById, month, today) : null), [entries, party, itemsById, month, today]);
  const atFirst = month <= first;
  const atLast = month >= current;

  const share = async (): Promise<void> => {
    if (!statement || busy) return;
    setBusy(true);
    setFailed(null);
    const kitchen = kitchenBranch().name;
    const res = await printKitchenStatement({
      statement,
      kitchenName: /le\s*laban/i.test(kitchen) ? kitchen : `Le Laban ${kitchen}`,
      partyName: party.name,
      kind: party.kind,
      madeAt: new Date(),
    });
    setBusy(false);
    setFailed(res.error);
  };

  const step = (by: number): void => { setMonth(shiftKitchenMonth(month, by)); setFailed(null); };

  return (
    <Sheet visible={visible} onClose={onClose} title="Statement">
      <View className="flex-row items-center justify-between">
        <Pressable onPress={() => step(-1)} disabled={atFirst} accessibilityRole="button" accessibilityLabel="Previous month" accessibilityState={{ disabled: atFirst }} className={arrow + (atFirst ? ' opacity-30' : '')}>
          <ChevronLeft size={20} color={colors.primary} />
        </Pressable>
        <Text className="text-base font-extrabold text-text-primary" accessibilityLiveRegion="polite">{kitchenMonthLabel(month)}</Text>
        <Pressable onPress={() => step(1)} disabled={atLast} accessibilityRole="button" accessibilityLabel="Next month" accessibilityState={{ disabled: atLast }} className={arrow + (atLast ? ' opacity-30' : '')}>
          <ChevronRight size={20} color={colors.primary} />
        </Pressable>
      </View>

      {statement ? (
        <View className="mb-3 mt-1">
          <Line label="Opening balance" value={statementBalance(statement.openingPaise)} />
          <Line label={`Bills · ${statement.bills}`} value={formatMoney(statement.billedPaise / 100)} />
          <Line label={`Payments · ${statement.payments}`} value={formatMoney(statement.paidPaise / 100)} />
          <Line strong label={statementClosingLabel(statement.closingPaise)} value={formatMoney(Math.abs(statement.closingPaise) / 100)} />
        </View>
      ) : error ? null : (
        <View className="py-3"><SkeletonRows count={3} label="Loading the statement" /></View>
      )}

      {error ? <Notice text={error} action={<LinkButton label="Try again" onPress={onRetry} />} /> : null}
      {failed ? <Notice text={failed} /> : null}
      {/* A list that failed to refresh may be missing entries, so it is not sent. */}
      <View className={error || failed ? 'mt-3' : undefined}>
        <PrimaryButton
          label={Platform.OS === 'web' ? 'Print / Save PDF' : 'Share PDF'}
          onPress={() => void share()}
          loading={busy}
          disabled={!statement || error !== null || isEmptyStatement(statement)}
          reason={statement && isEmptyStatement(statement) ? 'Nothing in this month' : undefined}
        />
      </View>
    </Sheet>
  );
}
