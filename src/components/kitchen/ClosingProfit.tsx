/**
 * Task 357: the closing profit of a month, laid out as the owner's sheet: total sales and the daily
 * average, opening and closing stock, the cost rows, net profit, MG and the profit left to share.
 * MG is typed here for the month; Excel (on the web) or shared text carries the same rows.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Share, View } from 'react-native';
import { Text, TextInput } from '@/components/ui/Typography';
import { ChevronLeft, ChevronRight, Download, RefreshCw } from 'lucide-react-native';
import { colors, semantic } from '@/lib/pos/brand';
import { backToKitchen } from '@/lib/pos/kitchen-nav';
import { useKitchenAccess, useKitchenData } from '@/lib/pos/use-kitchen-store';
import { useResponsive } from '@/lib/pos/useResponsive';
import { fetchKitchenStockEntries } from '@/lib/pos/kitchen-service';
import { kitchenCsvCell, kitchenMonthLabel, kitchenMonthRange, kitchenRangeLabel, kitchenToday, shiftKitchenMonth, validKitchenDate, type KitchenDateRange } from '@/lib/pos/kitchen-analytics-utils';
import { buildProfit, profitSheetRows, type ProfitLine } from '@/lib/pos/kitchen-profit-utils';
import { cleanTypedNumber, formatMoney, costsAsOf, parseAmount, stockMovements, stockWorth } from '@/lib/pos/kitchen-utils';
import { addDays } from '@/lib/pos/finance-utils';
import { downloadWorkbook, MONEY_FORMAT } from '@/lib/pos/xlsx-export';
import type { KitchenEntry, KitchenPartyKind } from '@/lib/pos/kitchen-types';
import { Card, KHeader, KScreen, LinkButton, Notice, SkeletonRows, useDesktopDensity } from './ui';
import { ReportDateRange } from './ReportDateRange';
import { useFetchedEntries } from './use-fetched-entries';
import { useLocalSearchParams } from 'expo-router';

const tabular = { fontVariant: ['tabular-nums' as const] };
const webNoOutline = Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {};
const control = 'min-h-12 min-w-12 flex-row items-center justify-center gap-2 rounded-xl px-3 hover:bg-accent-soft active:opacity-60 web:focus-visible:border web:focus-visible:border-primary';
const TYPES: KitchenEntry['type'][] = ['sent', 'bought', 'spent', 'carried'];

function startRange(from?: string, to?: string): KitchenDateRange {
  const today = kitchenToday();
  if (from && to && validKitchenDate(from) && validKitchenDate(to) && from <= to && to <= today) return { startDate: from, endDate: to };
  return kitchenMonthRange(today.slice(0, 7), today);
}

const dayCount = (range: KitchenDateRange): number =>
  Math.round((new Date(range.endDate + 'T12:00:00Z').getTime() - new Date(range.startDate + 'T12:00:00Z').getTime()) / 86_400_000) + 1;

/** MG is typed in the row itself, in rupees. */
function MgBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [focused, setFocused] = useState(false);
  return (
    <View className="h-11 w-[132px] flex-row items-center gap-1 rounded-[10px] bg-surface-elevated px-2.5" style={{ borderWidth: focused ? 2 : 1, borderColor: focused ? colors.primary : colors.border }}>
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
        accessibilityLabel="MG for the month"
        className="min-w-0 flex-1"
        style={{ padding: 0, textAlign: 'right', fontSize: 16, fontWeight: '700', color: colors.textPrimary, ...tabular, ...webNoOutline }}
      />
    </View>
  );
}

function Line({ line, mg, onMg }: { line: Exclude<ProfitLine, { kind: 'blank' }>; mg: string; onMg: (v: string) => void }) {
  const total = line.kind === 'total';
  const key = total && (line.key === 'net' || line.key === 'shareable');
  const negative = line.amount < 0;
  return (
    <View className={`min-h-12 flex-row items-center gap-3 px-4 py-2 ${key ? 'bg-surface-tint' : ''}`}>
      <View className="min-w-0 flex-1">
        <Text className={`${total ? 'text-[15px] font-extrabold' : 'text-sm font-semibold'} text-text-primary`} numberOfLines={1}>{line.label}</Text>
        {line.includes ? <Text className="mt-0.5 text-xs leading-4 text-text-secondary" numberOfLines={3}>{line.includes}</Text> : null}
      </View>
      {line.key === 'mg' ? <MgBox value={mg} onChange={onMg} /> : (
        <Text className={`${total ? 'text-base font-extrabold' : 'text-sm font-bold'}`} style={[{ color: negative ? semantic.danger : colors.textPrimary }, tabular]} accessibilityLabel={`${line.label}, ${formatMoney(line.amount)}`}>
          {formatMoney(line.amount)}
        </Text>
      )}
    </View>
  );
}

export function ClosingProfit() {
  const params = useLocalSearchParams<{ from?: string; to?: string }>();
  const access = useKitchenAccess();
  const desktop = useDesktopDensity();
  const { isTablet } = useResponsive();
  const phone = !isTablet;
  const today = kitchenToday();
  const kitchen = useKitchenData();
  const mayView = access.can('reports.view') && access.showAmounts;
  const mayExport = access.can('reports.export');
  const [range, setRange] = useState<KitchenDateRange>(() => startRange(params.from, params.to));
  const [mgByMonth, setMgByMonth] = useState<Record<string, string>>({});
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const month = range.startDate.slice(0, 7);
  const sameMonth = range.startDate.slice(0, 7) === range.endDate.slice(0, 7);
  const monthRange = kitchenMonthRange(month, today);
  const atLatest = month >= today.slice(0, 7);
  const changeMonth = (m: string) => setRange(kitchenMonthRange(m, today));
  const mgKey = `${range.startDate}:${range.endDate}`;
  const mgText = mgByMonth[mgKey] ?? '';

  // Every sale, buy, expense and amount brought forward of the dates, whatever the store holds.
  const filter = useMemo(() => ({ from: range.startDate, to: range.endDate, types: TYPES }), [range.startDate, range.endDate]);
  const fetched = useFetchedEntries(mayView ? `profit:${mgKey}` : null, filter, kitchen.loadedAt);

  // The stock at the start and the end of the dates, worked out as Month close and Opening & closing do it.
  const [stockEntries, setStockEntries] = useState<KitchenEntry[] | null>(null);
  const [stockError, setStockError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!mayView) return undefined;
    let live = true;
    setStockEntries(null);
    setStockError(null);
    void fetchKitchenStockEntries(range.startDate).then((res) => {
      if (!live) return;
      setStockEntries(res.data);
      setStockError(res.error);
    });
    return () => { live = false; };
  }, [range.startDate, refresh, mayView, kitchen.loadedAt]);
  const stock = useMemo(() => {
    if (!stockEntries) return null;
    const moves = stockMovements(stockEntries, kitchen.items, range.startDate, range.endDate);
    const all = [...kitchen.entries, ...stockEntries];
    const openCost = costsAsOf(all, addDays(range.startDate, -1));
    const closeCost = costsAsOf(all, range.endDate);
    const raw = stockWorth(kitchen.items, moves, openCost, 'raw_material', closeCost);
    const goods = stockWorth(kitchen.items, moves, openCost, 'finished_good', closeCost);
    return { opening: raw.opening + goods.opening, closing: raw.closing + goods.closing, unpriced: raw.unpriced + goods.unpriced };
  }, [stockEntries, kitchen.items, kitchen.entries, range.startDate, range.endDate]);

  const partyKind = useMemo(() => new Map<string, KitchenPartyKind>(kitchen.parties.map((p) => [p.id, p.kind])), [kitchen.parties]);
  const statement = useMemo(() => {
    if (!fetched.entries || !stock) return null;
    return buildProfit({ entries: fetched.entries, partyKind, openingStock: stock.opening, closingStock: stock.closing, days: dayCount(range), mg: parseAmount(mgText) });
  }, [fetched.entries, stock, partyKind, range, mgText]);

  const title = `Le Laban ${sameMonth && range.startDate === monthRange.startDate ? kitchenMonthLabel(month) : kitchenRangeLabel(range)}`;
  const exportSheet = async () => {
    if (!statement) return;
    setExportError(null);
    setExporting(true);
    const rows = profitSheetRows(title, statement);
    const name = `closing-profit-${range.startDate}-to-${range.endDate}`;
    try {
      if (Platform.OS === 'web') {
        await downloadWorkbook(`${name}.xlsx`, [{ name: 'Closing profit', rows, widths: [34, 16, 80], formats: { 1: MONEY_FORMAT } }]);
      } else {
        await Share.share({ title, message: rows.map((r) => r.map((c) => kitchenCsvCell(c)).join(',')).join('\n') });
      }
    } catch {
      setExportError('Unable to export. Please try again.');
    } finally {
      setExporting(false);
    }
  };

  if (!mayView) {
    return (
      <KScreen>
        <KHeader title="Closing profit" onBack={backToKitchen} />
        <Notice tone="neutral" text={access.can('reports.view') ? 'Your login does not show amounts. Ask the owner if you need them.' : 'Your login does not show reports. Ask the owner if you need them.'} />
      </KScreen>
    );
  }

  const loading = !statement && !fetched.error && !stockError;
  const controls = (
    <View className={phone ? 'flex-row items-center justify-between' : 'flex-row items-center gap-1'}>
      <View className="min-w-0 shrink flex-row items-center gap-1">
        <Pressable accessibilityRole="button" accessibilityLabel="Previous month" onPress={() => changeMonth(shiftKitchenMonth(month, -1))} className={control}>
          <ChevronLeft size={18} color={colors.primary} />
        </Pressable>
        <View className="min-w-0 shrink"><ReportDateRange value={range} onChange={setRange} label="Closing profit dates" /></View>
        <Pressable accessibilityRole="button" accessibilityLabel="Next month" disabled={atLatest} accessibilityState={{ disabled: atLatest }} onPress={() => changeMonth(shiftKitchenMonth(month, 1))}
          className={control + (atLatest ? ' opacity-40' : '')}>
          <ChevronRight size={18} color={colors.primary} />
        </Pressable>
      </View>
      <View className="flex-row items-center gap-1">
        {!phone ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Refresh the closing profit" onPress={() => { setRefresh((n) => n + 1); fetched.refresh(); }} className={control}>
            <RefreshCw size={18} color={colors.primary} />
          </Pressable>
        ) : null}
        {mayExport ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Export the closing profit" disabled={!statement || exporting} onPress={() => void exportSheet()} className={control + (!statement || exporting ? ' opacity-40' : '')}>
            <Download size={17} color={colors.primary} />
            <Text className="text-sm font-bold text-primary">{Platform.OS === 'web' ? (desktop ? 'Export Excel' : 'Excel') : 'Share'}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );

  return (
    <KScreen refreshing={false} onRefresh={phone ? () => { setRefresh((n) => n + 1); fetched.refresh(); } : undefined}>
      <KHeader title="Closing profit" subtitle={kitchenRangeLabel(range)} onBack={backToKitchen} />
      {controls}
      {fetched.error ? <Notice text={fetched.error} action={<LinkButton label="Retry" onPress={fetched.retry} />} /> : null}
      {stockError ? <Notice text={stockError} action={<LinkButton label="Retry" onPress={() => setRefresh((n) => n + 1)} />} /> : null}
      {exportError ? <Notice text={exportError} /> : null}
      {loading ? <View className="mt-3"><SkeletonRows count={6} height={48} label="Loading the closing profit" /></View> : null}
      {statement && stock ? (
        <>
          {stock.unpriced > 0 ? <Notice tone="neutral" text={`${stock.unpriced} ${stock.unpriced === 1 ? 'item has' : 'items have'} stock but no price, so ${stock.unpriced === 1 ? 'it counts' : 'they count'} as nothing in the stock figures.`} /> : null}
          {statement.unfiled > 0 ? <Notice tone="neutral" text={`${statement.unfiled} ${statement.unfiled === 1 ? 'expense has' : 'expenses have'} no category and ${statement.unfiled === 1 ? 'is' : 'are'} counted under Other exp.`} /> : null}
          <View className="mt-3" accessibilityLiveRegion="polite">
            <Card padded={false} style={{ overflow: 'hidden' }}>
              {statement.lines.map((line) => (line.kind === 'blank'
                ? <View key={line.key} className="h-2 border-t border-border-soft" />
                : <Line key={line.key} line={line} mg={mgText} onMg={(v) => setMgByMonth((now) => ({ ...now, [mgKey]: v }))} />))}
            </Card>
          </View>
        </>
      ) : null}
      {!statement && loading ? <ActivityIndicator accessibilityLabel="Loading" color={colors.primary} className="mt-2" /> : null}
    </KScreen>
  );
}
