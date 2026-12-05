/** Task 353: the totals and rows of a search in Analytics. */
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { fetchKitchenEntries } from '@/lib/pos/kitchen-service';
import { formatDayLabel, formatMoney, formatQty } from '@/lib/pos/kitchen-utils';
import type { FindHit, FindKind, FindResult } from '@/lib/pos/kitchen-find-utils';
import type { KitchenEntry } from '@/lib/pos/kitchen-types';

const tabular = { fontVariant: ['tabular-nums' as const] };

/** Every entry of the chosen dates, read once someone starts searching, and again when the dates change. */
export function useFindEntries(active: boolean, kind: FindKind, start: string, end: string, refresh: number): {
  entries: KitchenEntry[] | null; error: string | null;
} {
  const [state, setState] = useState<{ key: string; entries: KitchenEntry[] | null; error: string | null }>({ key: '', entries: null, error: null });
  const key = `${kind}:${start}:${end}:${refresh}`;
  useEffect(() => {
    if (!active) return;
    let live = true;
    void fetchKitchenEntries({ from: start, to: end, types: kind === 'sales' ? ['sent'] : ['bought', 'spent', 'carried'] })
      .then((res) => { if (live) setState({ key, entries: res.data, error: res.error }); });
    return () => { live = false; };
  }, [active, key, kind, start, end]);
  return state.key === key ? { entries: state.entries, error: state.error } : { entries: null, error: null };
}

export function FindTotals({ result }: { result: FindResult }) {
  const count = `${result.hits.length} ${result.hits.length === 1 ? 'entry' : 'entries'}`;
  return (
    <View className="gap-1 rounded-t-xl bg-surface-elevated px-3 py-3" accessibilityLiveRegion="polite">
      <View className="flex-row flex-wrap items-baseline justify-between gap-x-3">
        <Text className="text-xl font-extrabold text-text-primary" style={tabular}>{formatMoney(result.amount)}</Text>
        {result.quantities ? <Text className="text-base font-bold text-text-primary" style={tabular}>{result.quantities}</Text> : null}
      </View>
      <Text className="text-xs font-semibold text-text-secondary">{[count, result.withoutQty > 0 && result.quantities ? `${result.withoutQty} without a quantity` : ''].filter(Boolean).join(' · ')}</Text>
    </View>
  );
}

export function FindRow({ hit }: { hit: FindHit }) {
  return (
    <View className="min-h-14 flex-row items-center gap-3 border-t border-border-soft bg-surface-elevated px-3 py-2">
      <View className="min-w-0 flex-1">
        <Text className="text-sm font-bold text-text-primary" numberOfLines={1}>{hit.name}</Text>
        <Text className="text-xs leading-4 text-text-secondary" numberOfLines={2}>{formatDayLabel(hit.date, '')} · {hit.detail}</Text>
      </View>
      <View className="items-end">
        <Text className="text-sm font-extrabold text-text-primary" style={tabular}>{formatMoney(hit.amount)}</Text>
        {hit.qty !== null && hit.unit ? <Text className="text-xs font-semibold text-text-secondary" style={tabular}>{formatQty(hit.qty, hit.unit)}</Text> : null}
      </View>
    </View>
  );
}
