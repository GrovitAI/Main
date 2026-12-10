/** Task 209's profit statement and per-item rows, shown on Analysis's Profit tab (task 362). */
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Text } from '@/components/ui/Typography';
import { colors, semantic } from '@/lib/pos/brand';
import type { KitchenReport, KitchenReportRow } from '@/lib/pos/kitchen-analytics-types';
import { formatMoney } from '@/lib/pos/kitchen-utils';

const money = (paise: number): string => formatMoney(paise / 100);
const tabular = { fontVariant: ['tabular-nums' as const] };
const controls = 'min-h-12 min-w-12 flex-row items-center justify-center gap-2 rounded-xl px-3 py-2 hover:bg-accent-soft active:opacity-60 web:focus-visible:border web:focus-visible:border-primary';
const percent = (part: number, whole: number): string => whole > 0 ? Math.round(part / whole * 100) + '%' : '—';

/** The period's profit as a short statement: what came in, what it cost, what is left. */
export function ProfitStatement({ summary, desktop }: { summary: KitchenReport['summary']; desktop: boolean }) {
  const gross = summary.sales_paise - summary.cost_paise;
  const profit = gross - summary.expenses_paise;
  const lines: readonly { label: string; value: number; sign?: '−' | '='; strong?: boolean; note?: string }[] = [
    { label: 'Sales to branches', value: summary.sales_paise },
    { label: 'Cost of goods sent', value: summary.cost_paise, sign: '−' },
    { label: 'Gross profit', value: gross, sign: '=', strong: true, note: percent(gross, summary.sales_paise) },
    { label: 'Other expenses', value: summary.expenses_paise, sign: '−' },
    { label: 'Profit for the period', value: profit, sign: '=', strong: true, note: percent(profit, summary.sales_paise) },
  ];
  return <View testID="kitchen-profit-statement" className={'gap-2 rounded-xl border border-border-soft bg-surface-elevated py-3 ' + (desktop ? 'px-4' : 'px-3')}>
    {summary.cost_missing_items > 0 ? <View className="gap-2 rounded-lg bg-surface-tint p-3">
      <Text className="text-sm font-semibold leading-5 text-text-primary">{summary.cost_missing_items === 1 ? '1 finished good sent has no cost yet' : summary.cost_missing_items + ' finished goods sent have no cost yet'} ({money(summary.cost_missing_sales_paise)} of sales).</Text>
      <Text className="text-xs leading-5 text-text-secondary">Their cost counts as zero here, so profit reads high until you set it.</Text>
      <Pressable accessibilityRole="button" onPress={() => router.push('/central-kitchen/finished-goods' as never)} className={controls + ' self-start border border-border bg-surface-elevated'}><Text className="text-sm font-bold text-primary">Set costs in Finished goods</Text></Pressable>
    </View> : null}
    <View className={desktop ? 'max-w-[560px]' : ''}>
      {lines.map(line => <View key={line.label} className={'min-h-11 flex-row items-center gap-3 ' + (line.sign === '=' ? 'border-t border-border-soft' : '')}>
        <Text className="w-4 text-sm font-bold text-text-secondary">{line.sign ?? ''}</Text>
        <Text className={'min-w-0 flex-1 text-sm leading-5 ' + (line.strong ? 'font-bold text-text-primary' : 'text-text-secondary')}>{line.label}</Text>
        {line.note ? <Text className="text-xs text-text-secondary" style={tabular}>{line.note}</Text> : null}
        <Text className={(line.strong ? 'text-base font-extrabold' : 'text-sm font-semibold') + ' text-right'} style={{ ...tabular, color: line.strong && line.value < 0 ? semantic.danger : colors.textPrimary, minWidth: 96 }}>{money(line.value)}</Text>
      </View>)}
    </View>
    <Text className="text-xs leading-5 text-text-secondary">Purchases of {money(summary.purchases_paise)} are not subtracted again: their cost is inside each finished good’s cost per unit.</Text>
  </View>;
}

/** One finished good: quantity sent, what branches paid, what it cost, and what is left. */
export function ProfitRow({ row, desktop }: { row: KitchenReportRow; desktop: boolean }) {
  const quantity = (row.quantity ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 3 }) + ' ' + (row.unit ?? '');
  const profit = row.cost_paise === null ? null : row.amount_paise - row.cost_paise;
  const profitText = profit === null ? 'No cost set' : money(profit);
  const profitColor = profit === null ? colors.textSecondary : profit < 0 ? semantic.danger : colors.textPrimary;
  if (desktop) {
    return <View testID="kitchen-report-row" className="min-h-[52px] flex-row items-center gap-4 border-b border-border-soft bg-surface-elevated px-4 py-2">
      <View className="min-w-0 flex-1"><Text className="text-sm font-bold text-text-primary">{row.item}</Text><Text className="text-xs leading-4 text-text-secondary">{row.documents} {row.documents === 1 ? 'send' : 'sends'}</Text></View>
      <Text className="w-28 text-right text-sm text-text-secondary" style={tabular}>{quantity}</Text>
      <Text className="w-28 text-right text-sm text-text-primary" style={tabular}>{money(row.amount_paise)}</Text>
      <Text className="w-28 text-right text-sm text-text-secondary" style={tabular}>{row.cost_paise === null ? '—' : money(row.cost_paise)}</Text>
      <View className="w-28 items-end"><Text className="text-sm font-bold" style={{ ...tabular, color: profitColor }}>{profitText}</Text>{profit !== null ? <Text className="text-xs text-text-secondary" style={tabular}>{percent(profit, row.amount_paise)}</Text> : null}</View>
    </View>;
  }
  return <View testID="kitchen-report-row" className="min-h-[62px] flex-row items-center gap-3 border-b border-border-soft bg-surface-elevated px-3 py-2">
    <View className="min-w-0 flex-1">
      <Text className="text-sm font-bold leading-5 text-text-primary">{row.item}</Text>
      <Text className="text-xs leading-4 text-text-secondary" style={tabular}>{quantity} · sales {money(row.amount_paise)}{row.cost_paise === null ? '' : ' · cost ' + money(row.cost_paise)}</Text>
    </View>
    <View className="shrink-0 items-end">
      <Text className="text-sm font-bold leading-5" style={{ ...tabular, color: profitColor }}>{profitText}</Text>
      {profit !== null ? <Text className="text-xs leading-4 text-text-secondary" style={tabular}>{percent(profit, row.amount_paise)}</Text> : null}
    </View>
  </View>;
}
