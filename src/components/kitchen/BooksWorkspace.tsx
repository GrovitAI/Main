/**
 * Task 362: the Cash book and the Bank book, which open from Analysis's menu now that Analysis is
 * Income, Expense and Profit. The figures come from kitchen_range_report as before.
 */
import { useEffect, useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, Share, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { ChevronLeft, ChevronRight, Download, FileSpreadsheet, RefreshCw } from 'lucide-react-native';
import { Text } from '@/components/ui/Typography';
import { ReportDateRange } from '@/components/kitchen/ReportDateRange';
import { Empty, KHeader, KScreen, LinkButton, LoadingBar, MoreMenu, Notice, Segmented, SkeletonRows, type MenuItem } from '@/components/kitchen/ui';
import { colors, semantic } from '@/lib/pos/brand';
import { backToKitchen } from '@/lib/pos/kitchen-nav';
import { fetchKitchenReport, KITCHEN_REPORT_PAGE_SIZE } from '@/lib/pos/kitchen-analytics-service';
import { kitchenMonthRange, kitchenReportCsv, kitchenReportSheets, kitchenToday, shiftKitchenMonth, validKitchenDate, type KitchenDateRange } from '@/lib/pos/kitchen-analytics-utils';
import type { KitchenReport, KitchenReportFilter, KitchenReportRow } from '@/lib/pos/kitchen-analytics-types';
import { formatDayLabel, formatMoney } from '@/lib/pos/kitchen-utils';
import { useKitchenAccess } from '@/lib/pos/use-kitchen-store';
import { downloadWorkbook } from '@/lib/pos/xlsx-export';

type Book = 'cash' | 'bank';
const BOOKS: readonly { value: Book; label: string }[] = [{ value: 'cash', label: 'Cash' }, { value: 'bank', label: 'Bank' }];
const money = (paise: number): string => formatMoney(paise / 100);
const tabular = { fontVariant: ['tabular-nums' as const] };
const controls = 'min-h-12 min-w-12 flex-row items-center justify-center gap-2 rounded-xl px-3 py-2 hover:bg-accent-soft active:opacity-60 web:focus-visible:border web:focus-visible:border-primary';

export function BooksWorkspace() {
  const access = useKitchenAccess();
  const params = useLocalSearchParams<{ report?: string; from?: string; to?: string }>();
  const today = kitchenToday();
  const [book, setBook] = useState<Book>(() => BOOKS.find(b => b.value === params.report)?.value ?? 'cash');
  const [range, setRange] = useState<KitchenDateRange>(() => params.from && params.to && validKitchenDate(params.from) && validKitchenDate(params.to) && params.to >= params.from
    ? { startDate: params.from, endDate: params.to } : kitchenMonthRange(today.slice(0, 7), today));
  const month = range.startDate.slice(0, 7);
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [report, setReport] = useState<KitchenReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const filter = useMemo<KitchenReportFilter>(() => ({ month, ...range, report: book, page }), [month, range, book, page]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null);
    void fetchKitchenReport(filter, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (!result.data || result.error) { setReport(null); setError(result.error ?? 'Unable to load this report.'); return; }
      setReport(result.data);
    });
    return () => controller.abort();
  }, [filter, refresh]);

  const changeDates = (next: KitchenDateRange): void => { setPage(0); setRange(next); };
  const changeMonth = (next: string): void => changeDates(kitchenMonthRange(next, today));
  const exportReport = async (format: 'csv' | 'xlsx'): Promise<void> => {
    if (exporting || !report?.total_rows) return;
    setExporting(true); setError(null);
    try {
      const result = await fetchKitchenReport(filter, undefined, true);
      if (!result.data || result.error) { setError(result.error ?? 'Unable to export this report.'); return; }
      const name = 'kitchen-' + book + '-' + range.startDate + '-to-' + range.endDate;
      if (format === 'xlsx') { await downloadWorkbook(name + '.xlsx', kitchenReportSheets(result.data, filter)); return; }
      const csv = kitchenReportCsv(result.data, filter);
      if (Platform.OS === 'web') {
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
        const link = document.createElement('a');
        link.href = url; link.download = name + '.csv';
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else await Share.share({ title: 'Kitchen ' + book, message: csv });
    } catch {
      setError('Unable to export. Please try again.');
    } finally {
      setExporting(false);
    }
  };
  const mayExport = access.can('reports.export');
  const menu: MenuItem[] = [
    ...(mayExport && Platform.OS === 'web' ? [{ label: 'Export Excel', icon: FileSpreadsheet, onPress: () => void exportReport('xlsx') }] : []),
    ...(mayExport ? [{ label: Platform.OS === 'web' ? 'Export CSV' : 'Share', icon: Download, onPress: () => void exportReport('csv') }] : []),
    { label: 'Refresh', icon: RefreshCw, onPress: () => setRefresh(value => value + 1) },
  ];
  const currentMonth = month >= today.slice(0, 7);

  const header = <View className="gap-2.5 pb-2">
    <Segmented options={BOOKS} value={book} onChange={next => { setPage(0); setBook(next); }} />
    <View className="flex-row items-center gap-1">
      <Pressable accessibilityRole="button" accessibilityLabel="Previous month" onPress={() => changeMonth(shiftKitchenMonth(month, -1))} className={controls}><ChevronLeft size={18} color={colors.primary} /></Pressable>
      <View className="min-w-0 max-w-[260px] shrink"><ReportDateRange value={range} onChange={changeDates} /></View>
      <Pressable accessibilityRole="button" accessibilityLabel="Next month" accessibilityState={{ disabled: currentMonth }} disabled={currentMonth} onPress={() => changeMonth(shiftKitchenMonth(month, 1))} className={controls + (currentMonth ? ' opacity-40' : '')}><ChevronRight size={18} color={colors.primary} /></Pressable>
      <View className="ml-auto"><MoreMenu label="Report actions" items={menu} /></View>
    </View>
    <LoadingBar active={loading && !!report} />
    {error ? <Notice text={error} action={<LinkButton label="Retry" onPress={() => setRefresh(value => value + 1)} />} /> : null}
    {report ? <View className="flex-row gap-2">
      {([['Received', report.filtered_in_paise, semantic.success], ['Paid', report.filtered_out_paise, semantic.danger]] as const).map(([label, value, tone]) =>
        <View key={label} className="min-w-0 flex-1 rounded-2xl border border-border-soft bg-surface-elevated px-3.5 py-3">
          <Text className="text-sm font-bold text-text-secondary">{label}</Text>
          <Text className="text-xl font-extrabold" style={{ ...tabular, color: tone }} numberOfLines={1}>{money(value)}</Text>
        </View>)}
    </View> : null}
    {loading && !report ? <SkeletonRows count={5} height={48} label="Loading report" /> : null}
  </View>;

  return <KScreen scroll={false}>
    <View className="w-full max-w-[880px] flex-1 self-center px-3">
      <KHeader title="Cash and bank book" onBack={backToKitchen} />
      <FlatList className="flex-1" data={report?.rows ?? []} keyExtractor={row => row.key} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 32 }}
        ListHeaderComponent={header}
        ListEmptyComponent={!loading && !error ? <View className="rounded-xl bg-surface-elevated"><Empty title="Nothing in these dates" body="Choose another month." /></View> : null}
        renderItem={({ item }) => <View style={loading ? { opacity: 0.45 } : undefined}><MoneyRow row={item} /></View>}
        ListFooterComponent={report && report.total_rows > KITCHEN_REPORT_PAGE_SIZE ? <View className="mt-3 flex-row items-center justify-between gap-2">
          <Pressable accessibilityRole="button" disabled={page === 0 || loading} onPress={() => setPage(value => value - 1)} className={controls + (page === 0 || loading ? ' opacity-40' : '')}><Text className="font-bold text-primary">Previous</Text></Pressable>
          <Text className="text-xs text-text-secondary">Page {page + 1} of {Math.ceil(report.total_rows / KITCHEN_REPORT_PAGE_SIZE)}</Text>
          <Pressable accessibilityRole="button" disabled={(page + 1) * KITCHEN_REPORT_PAGE_SIZE >= report.total_rows || loading} onPress={() => setPage(value => value + 1)} className={controls + ((page + 1) * KITCHEN_REPORT_PAGE_SIZE >= report.total_rows || loading ? ' opacity-40' : '')}><Text className="font-bold text-primary">Next</Text></Pressable>
        </View> : null} />
    </View>
  </KScreen>;
}

/** One movement of money: who or what, when and how, and which way it went. */
function MoneyRow({ row }: { row: KitchenReportRow }) {
  const received = row.money_in_paise > 0;
  const detail = [row.date ? formatDayLabel(row.date, '') : '', row.source, row.category, row.mode?.toUpperCase()].filter(Boolean).join(' · ');
  return <View testID="kitchen-report-row" className="min-h-[58px] flex-row items-center gap-3 border-b border-border-soft bg-surface-elevated px-3 py-2">
    <View className="min-w-0 flex-1">
      <Text className="text-sm font-bold leading-5 text-text-primary">{row.party}</Text>
      <Text className="text-xs leading-4 text-text-secondary">{detail}</Text>
    </View>
    <View className="shrink-0 items-end">
      <Text className="text-sm font-extrabold" style={{ ...tabular, color: received ? semantic.success : semantic.danger }}>{money(received ? row.money_in_paise : row.money_out_paise)}</Text>
      <Text className="text-xs text-text-secondary">{received ? 'Received' : 'Paid'}</Text>
    </View>
  </View>;
}

