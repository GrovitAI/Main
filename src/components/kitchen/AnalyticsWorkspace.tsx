import { useEffect, useMemo, useRef, useState } from 'react';
import { useKitchenAccess, useKitchenData } from '@/lib/pos/use-kitchen-store';
import { ActivityIndicator, Animated, FlatList, Modal, Platform, Pressable, ScrollView, Share, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Text } from '@/components/ui/Typography';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CalendarCheck, ChevronLeft, ChevronRight, Download, FileSpreadsheet, Info, RefreshCw, Settings2, Package, ShoppingBasket, Receipt, MoreHorizontal, TrendingUp, X } from 'lucide-react-native';
import { colors, semantic } from '@/lib/pos/brand';
import { getTenantContext } from '@/lib/pos/tenant-context';
import { useSessionStore } from '@/lib/pos/use-session-store';
import { kitchenBranch } from '@/lib/pos/kitchen-service';
import { fetchKitchenReport, KITCHEN_REPORT_PAGE_SIZE } from '@/lib/pos/kitchen-analytics-service';
import { kitchenMonthRange, kitchenRangeLabel, kitchenReportCsv, kitchenReportSheets, kitchenToday, shiftKitchenMonth } from '@/lib/pos/kitchen-analytics-utils';
import { downloadWorkbook } from '@/lib/pos/xlsx-export';
import type { KitchenDateRange } from '@/lib/pos/kitchen-analytics-utils';
import type { KitchenReport, KitchenReportFilter, KitchenReportKind, KitchenReportRow } from '@/lib/pos/kitchen-analytics-types';
import { formatMoney, formatQty } from '@/lib/pos/kitchen-utils';
import { Empty, KScreen, LoadingBar, Notice, Reveal, SearchBox, SkeletonRows, useEnterOnChange, useSlidingRect } from '@/components/kitchen/ui';
import { FindRow, FindTotals, useFindEntries } from '@/components/kitchen/FindResults';
import { findEntries, type FindHit } from '@/lib/pos/kitchen-find-utils';
import { ReportSelect } from '@/components/kitchen/ReportSelect';
import { ReportDateRange } from '@/components/kitchen/ReportDateRange';

const money = (paise: number): string => formatMoney(paise / 100);

/**
 * A phone's item sales (task 232, owner's pick Analytics A): the best-selling items by value,
 * each with its rank, sales, quantity, share of all sales and a bar against the top seller. The
 * report's rows are item and branch pairs loaded 50 at a time, so the ranking adds up the rows on
 * hand and says so when more are still to load.
 */
function ItemSales({ rows, totalPaise, partial }: { rows: readonly KitchenReportRow[]; totalPaise: number; partial: boolean }) {
  const items = useMemo(() => {
    const byItem = new Map<string, { id: string; name: string; unit: string | null; qty: number; paise: number }>();
    for (const row of rows) {
      if (row.kind !== 'sale' || !row.item_id) continue;
      const seen = byItem.get(row.item_id) ?? { id: row.item_id, name: row.item ?? 'Item', unit: row.unit, qty: 0, paise: 0 };
      seen.qty += row.quantity ?? 0;
      seen.paise += row.amount_paise;
      byItem.set(row.item_id, seen);
    }
    return [...byItem.values()].sort((a, b) => b.paise - a.paise).slice(0, 5);
  }, [rows]);
  const top = items[0]?.paise ?? 0;
  if (items.length === 0 || top <= 0) return null;
  return (
    <View className="gap-1.5" testID="kitchen-item-sales">
      <View className="flex-row items-center justify-between px-1">
        <Text className="text-xs font-extrabold uppercase tracking-wide text-text-secondary">Item sales</Text>
        {partial ? <Text className="text-xs font-semibold text-text-secondary">From the rows loaded</Text> : null}
      </View>
      <View className="rounded-[18px] border border-border-soft bg-surface-elevated px-3.5 py-1">
        {items.map((item, i) => (
          <View key={item.id} className={'py-2.5 ' + (i === 0 ? '' : 'border-t border-border-soft')}>
            <View className="flex-row items-center gap-2.5">
              <View className="h-7 w-7 items-center justify-center rounded-[9px] bg-surface-tint"><Text className="text-[13px] font-extrabold text-primary">{i + 1}</Text></View>
              <View className="min-w-0 flex-1">
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="min-w-0 flex-1 text-[15px] font-bold text-text-primary" numberOfLines={1}>{item.name}</Text>
                  <Text className="text-[15px] font-bold text-text-primary" style={tabular}>{money(item.paise)}</Text>
                </View>
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="text-xs font-semibold text-text-secondary" style={tabular}>{item.unit ? formatQty(item.qty, item.unit) : item.qty}</Text>
                  <Text className="text-xs font-semibold text-text-secondary" style={tabular}>{totalPaise > 0 ? Math.round(item.paise / totalPaise * 100) + '%' : ''}</Text>
                </View>
              </View>
            </View>
            <View className="ml-[38px] mt-1.5 h-2 overflow-hidden rounded-full" style={{ backgroundColor: colors.surfaceTint }}>
              <View className="h-full rounded-full bg-primary" style={{ width: Math.max(2, Math.round(item.paise / top * 100)) + '%' as `${number}%` }} />
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}
const tabular = { fontVariant: ['tabular-nums' as const] };
const controls = 'min-h-12 min-w-12 flex-row items-center justify-center gap-2 rounded-xl px-3 py-2 hover:bg-accent-soft active:opacity-60 web:focus-visible:border web:focus-visible:border-primary';
const ALL_TABS: readonly { id: KitchenReportKind; label: string }[] = [{ id: 'sales', label: 'Sales' }, { id: 'purchases', label: 'Purchases' }, { id: 'cash', label: 'Cash' }, { id: 'bank', label: 'Bank' }, { id: 'profit', label: 'Profit' }];
/** Cash and Bank are both money-movement registers: no drill-down, no filters, received/paid columns. */
const isMoney = (kind: KitchenReportKind): boolean => kind === 'cash' || kind === 'bank';
/** Only Sales and Purchases have branch, item, vendor or category filters and a drill-down. */
const hasFilters = (kind: KitchenReportKind): boolean => kind === 'sales' || kind === 'purchases';
const dim = { opacity: 0.45 };
const percent = (part: number, whole: number): string => whole > 0 ? Math.round(part / whole * 100) + '%' : '—';

export function AnalyticsWorkspace() {
  const insets = useSafeAreaInsets();
  const kitchenAccess = useKitchenAccess();
  const mayExport = kitchenAccess.can('reports.export');
  const mayInvoices = kitchenAccess.can('invoices.create') || kitchenAccess.can('invoices.receive') || kitchenAccess.can('invoices.cancel');
  // Profit is all amounts; a quantities-only login does not get the tab.
  const tabs = ALL_TABS.filter(tab => tab.id !== 'profit' || kitchenAccess.showAmounts);
  const { width } = useWindowDimensions();
  const [reportWidth, setReportWidth] = useState(width);
  // The sidebar and phone frame reduce the actual space available to reports.
  const desktop = Platform.OS === 'web' && reportWidth >= 700;
  const toolbar = Platform.OS === 'web' && reportWidth >= 840;
  const inlineFilters = reportWidth >= 640;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const session = useSessionStore(state => state.session);
  const { tenant_id } = getTenantContext();
  const branchId = kitchenBranch().id;
  const today = kitchenToday();
  const [dateRange, setDateRange] = useState<KitchenDateRange>(() => kitchenMonthRange(today.slice(0, 7), today));
  const month = dateRange.startDate.slice(0, 7);
  const [kind, setKind] = useState<KitchenReportKind>('sales');
  // The blue report highlight slides between tabs (task 214).
  const kindIndex = tabs.findIndex(tab => tab.id === kind);
  const tabSlide = useSlidingRect(kindIndex);
  const tabScroll = useRef<ScrollView>(null);
  const tabLeft = useRef<number[]>([]);
  // Every tab is the same width, so the highlight keeps one size as it moves:
  // the widest name plus 12 px a side, or an equal share of the row when that is
  // wider. A phone row that can't hold them all scrolls, faded at the cut edge.
  const labelWidths = useRef<number[]>([]);
  const [widestLabel, setWidestLabel] = useState(0);
  const [tabView, setTabView] = useState({ width: 0, content: 0, x: 0 });
  // Names are measured in a hidden copy the tab width can't squeeze, so a late font still resizes them.
  const measureLabel = (i: number) => (width: number): void => {
    labelWidths.current[i] = width;
    setWidestLabel(Math.ceil(Math.max(...labelWidths.current.filter(w => w !== undefined))));
  };
  const share = desktop || !tabView.width ? 0 : Math.floor((tabView.width - 4 * (tabs.length - 1)) / tabs.length);
  // 24 px of padding, 2 px of focus border, and 2 px because a measured width is rounded down.
  const tabWidth = widestLabel ? Math.max(widestLabel + 28, share, desktop ? 80 : 0) : undefined;
  const onTabScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const x = event.nativeEvent.contentOffset.x;
    setTabView(value => (Math.abs(value.x - x) < 1 ? value : { ...value, x }));
  };
  const fadeLeft = !desktop && tabView.x > 1;
  const fadeRight = !desktop && tabView.content > tabView.width + 1 && tabView.x < tabView.content - tabView.width - 1;
  useEffect(() => {
    const x = tabLeft.current[kindIndex];
    if (x !== undefined) tabScroll.current?.scrollTo({ x: Math.max(0, x - 24), animated: true });
  }, [kindIndex]);
  const [partyId, setPartyId] = useState<string | null>(null);
  const [itemId, setItemId] = useState<string | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [includeExpenses, setIncludeExpenses] = useState(false);
  // Task 353: a name typed here lists everything of that name in the chosen dates, with its totals.
  const [find, setFind] = useState('');
  const [detail, setDetail] = useState(false);
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [report, setReport] = useState<KitchenReport | null>(null);
  // Task 216: while a new report loads, the last one stays on screen, dimmed and
  // not tappable, under a thin moving line; its rows keep the shape they were
  // loaded for. Only the very first load shows placeholder rows.
  const [shownFor, setShownFor] = useState<KitchenReportFilter | null>(null);
  const rowKind = shownFor?.report ?? kind;
  const rowDetail = shownFor?.detail ?? detail;
  const salesColumns = desktop && rowKind === 'sales' && !rowDetail;
  // Each report that arrives fades its rows and totals up into place (task 215).
  const reportsShown = useRef(0);
  const reportEnter = useEnterOnChange(report ? String(reportsShown.current) : 'loading');
  const [filterOptions, setFilterOptions] = useState<KitchenReport['options']>({ branches: [], items: [], vendors: [], categories: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const exportController = useRef<AbortController | null>(null);
  const drillBase = useRef<{ partyId: string | null; itemId: string | null; category: string | null } | null>(null);
  const filter = useMemo<KitchenReportFilter>(() => ({ month, ...dateRange, report: kind, partyId, itemId, category, includeExpenses, detail, page }), [month, dateRange, kind, partyId, itemId, category, includeExpenses, detail, page]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null); setExportError(null);
    void fetchKitchenReport(filter, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (!result.data || result.error) { setReport(null); setShownFor(null); setError(result.error ?? 'Unable to load this report.'); return; }
      reportsShown.current += 1; setReport(result.data); setShownFor(filter); setFilterOptions(result.data.options);
    });
    return () => controller.abort();
  }, [filter, refresh, tenant_id, branchId, session?.userId]);
  useEffect(() => {
    exportController.current?.abort(); setExporting(false);
    return () => exportController.current?.abort();
  }, [filter, tenant_id, branchId]);

  const books = useKitchenData();
  const searchable = kind === 'sales' || kind === 'purchases';
  const finding = searchable && find.trim().length > 0;
  const findKind = kind === 'sales' ? 'sales' : 'purchases';
  const found = useFindEntries(finding, findKind, dateRange.startDate, dateRange.endDate, refresh);
  const result = useMemo(() => (finding && found.entries ? findEntries(found.entries, findKind, find, { items: books.itemsById, parties: books.partiesById }) : null),
    [finding, found.entries, findKind, find, books.itemsById, books.partiesById]);
  const rows: ({ key: string; hit: FindHit } | { key: string; row: KitchenReportRow })[] = finding
    ? (result?.hits ?? []).map(hit => ({ key: hit.key, hit }))
    : (report?.rows ?? []).map(row => ({ key: row.key, row }));

  const resetFilters = () => { setPartyId(null); setItemId(null); setCategory(null); setPage(0); setDetail(false); drillBase.current = null; };
  const changeDates = (next: KitchenDateRange) => {
    if (next.startDate === dateRange.startDate && next.endDate === dateRange.endDate) return;
    resetFilters(); setFilterOptions({ branches: [], items: [], vendors: [], categories: [] }); setDateRange(next);
  };
  const changeMonth = (next: string) => changeDates(kitchenMonthRange(next, today));
  const chooseReport = (next: KitchenReportKind) => { resetFilters(); setKind(next); };
  const inspect = (row: KitchenReportRow) => {
    if (loading || detail || !hasFilters(kind)) return;
    drillBase.current = { partyId, itemId, category };
    if (kind === 'sales') { setPartyId(row.party_id); setItemId(row.item_id); } else setCategory(row.category);
    setDetail(true); setPage(0);
  };
  const closeDetail = () => {
    const base = drillBase.current;
    if (base) { setPartyId(base.partyId); setItemId(base.itemId); setCategory(base.category); }
    setDetail(false); setPage(0); drillBase.current = null;
  };
  // Task 338: Excel as well as CSV, in the browser. The installed app keeps sharing the CSV text.
  const exportReport = async (format: 'csv' | 'xlsx') => {
    if (loading || exporting || !report || report.total_rows === 0) return;
    const controller = new AbortController();
    exportController.current = controller;
    setExporting(true); setExportError(null);
    try {
      const result = await fetchKitchenReport(filter, controller.signal, true);
      if (controller.signal.aborted) return;
      if (!result.data || result.error) { setExportError(result.error ?? 'Unable to export this report.'); return; }
      const name = 'kitchen-' + kind + '-' + dateRange.startDate + '-to-' + dateRange.endDate;
      if (format === 'xlsx' && Platform.OS === 'web') {
        await downloadWorkbook(name + '.xlsx', kitchenReportSheets(result.data, filter));
        return;
      }
      const csv = kitchenReportCsv(result.data, filter);
      if (Platform.OS === 'web') {
        // Use the same browser download mechanism as the main Analytics module.
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
        const link = document.createElement('a');
        link.href = url; link.download = name + '.csv';
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else await Share.share({ title: 'Kitchen ' + kind + ' ' + kitchenRangeLabel(dateRange), message: csv });
    } catch {
      if (!controller.signal.aborted) setExportError('Unable to export. Please try again.');
    } finally {
      if (exportController.current === controller) { exportController.current = null; setExporting(false); }
    }
  };
  const title = kind === 'sales' ? 'Item sales to branches' : kind === 'purchases' ? includeExpenses ? 'All spending by category' : 'Purchases by category' : kind === 'bank' ? 'Bank and UPI received and paid' : kind === 'profit' ? 'Profit by finished good' : 'Cash received and paid';
  const summary = report?.summary;
  const stale = loading && report !== null;
  const metrics = [
    { label: 'Sales to branches', value: summary?.sales_paise, Icon: Package },
    { label: 'Purchases', value: summary?.purchases_paise, Icon: ShoppingBasket },
    { label: 'Other expenses', value: summary?.expenses_paise, Icon: Receipt },
  ];
  // Keep exact large amounts readable instead of shrinking them to fit a phone column.
  const stackedMetrics = !desktop && metrics.some(metric => metric.value !== undefined && money(metric.value).length * 11 > (reportWidth - 110) / 3);
  const activeFilters = Number(partyId !== null) + Number(itemId !== null) + Number(category !== null) + Number(kind === 'purchases' && includeExpenses);
  const filterSummary = [
    kind === 'purchases' && includeExpenses ? 'Purchases + other expenses' : null,
    partyId ? [...filterOptions.branches, ...filterOptions.vendors].find(option => option.id === partyId)?.label : null,
    itemId ? filterOptions.items.find(option => option.id === itemId)?.label : null,
    category,
  ].filter(Boolean).join(' · ');
  const datePicker = <ReportDateRange value={dateRange} onChange={changeDates} />;
  const monthControls = <View className="min-w-0 max-w-[380px] flex-row items-center gap-1">
    <Pressable accessibilityRole="button" accessibilityLabel="Previous month" onPress={() => changeMonth(shiftKitchenMonth(month, -1))} className={controls}><ChevronLeft size={18} color={colors.primary} /></Pressable>
    <View className="min-w-0 shrink">{datePicker}</View>
    <Pressable accessibilityRole="button" accessibilityLabel="Next month" accessibilityState={{ disabled: month >= today.slice(0, 7) }} disabled={month >= today.slice(0, 7)} onPress={() => changeMonth(shiftKitchenMonth(month, 1))} className={controls + (month >= today.slice(0, 7) ? ' opacity-40' : '')}><ChevronRight size={18} color={colors.primary} /></Pressable>
  </View>;
  const infoButton = <Pressable accessibilityRole="button" accessibilityLabel="About these reports" accessibilityState={{ expanded: notesOpen }} onPress={() => setNotesOpen(value => !value)} className={controls}>
          <Info size={18} color={colors.primary} />
        </Pressable>;
  // Task 318: the month close for the dates on screen.
  const openMonthClose = () => router.push({ pathname: '/central-kitchen/month-close', params: { from: dateRange.startDate, to: dateRange.endDate } } as never);
  const headerActions = <View className="flex-row gap-1">
        {desktop ? <Pressable accessibilityRole="button" accessibilityLabel="Month close" onPress={openMonthClose} className={controls}>
          <CalendarCheck size={18} color={colors.primary} /><Text className="text-sm font-bold text-primary">Month close</Text>
        </Pressable> : null}
        {desktop && kind === 'sales' && mayInvoices ? <Pressable accessibilityRole="button" accessibilityLabel="Branch invoices" onPress={() => router.push({ pathname: '/central-kitchen/invoices', params: { start: dateRange.startDate, end: dateRange.endDate, ...(partyId ? { party: partyId } : {}) } } as never)} className={controls}>
          <Receipt size={18} color={colors.primary} /><Text className="text-sm font-bold text-primary">Invoices</Text>
        </Pressable> : null}
        {desktop ? infoButton : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh reports" disabled={loading} onPress={() => setRefresh(value => value + 1)} className={controls + (loading ? ' opacity-40' : '')}>
          <RefreshCw size={18} color={colors.primary} />
        </Pressable>
  </View>;
  const exportButton = (
    <View className="flex-row items-center gap-1">
      {Platform.OS === 'web' ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Export report Excel" disabled={loading || exporting || !report?.total_rows} onPress={() => void exportReport('xlsx')}
          className={controls + ((loading || exporting || !report?.total_rows) ? ' opacity-40' : '')}>
          {exporting ? <ActivityIndicator size="small" color={colors.primary} /> : <FileSpreadsheet size={17} color={colors.primary} />}
          <Text className="text-sm font-bold text-primary">Export Excel</Text>
        </Pressable>
      ) : null}
      <Pressable accessibilityRole="button" accessibilityLabel="Export report CSV" disabled={loading || exporting || !report?.total_rows} onPress={() => void exportReport('csv')}
        className={controls + ((loading || exporting || !report?.total_rows) ? ' opacity-40' : '')}>
        {exporting && Platform.OS !== 'web' ? <ActivityIndicator size="small" color={colors.primary} /> : <Download size={17} color={colors.primary} />}
        <Text className="text-sm font-bold text-primary">{Platform.OS === 'web' ? 'CSV' : 'Share'}</Text>
      </Pressable>
    </View>
  );
  const currentRange = kitchenMonthRange(today.slice(0, 7), today);
  const currentMonth = dateRange.startDate === currentRange.startDate && dateRange.endDate === currentRange.endDate;
  const period = <Text className="text-xs text-text-secondary">{currentMonth ? 'Up to ' + kitchenRangeLabel({ startDate: today, endDate: today }) : kitchenRangeLabel(dateRange)}</Text>;
  // Totals describe the report on screen, which may still be the previous one while a new one loads.
  const rowCountLabel = rowKind === 'profit' ? report?.total_rows === 1 ? 'finished good' : 'finished goods'
    : rowDetail || isMoney(rowKind) ? report?.total_rows === 1 ? 'row' : 'rows'
    : rowKind === 'sales' ? desktop ? report?.total_rows === 1 ? 'item / branch combination' : 'item / branch combinations' : report?.total_rows === 1 ? 'combination' : 'combinations'
    : report?.total_rows === 1 ? 'category' : 'categories';
  const reportTotal = report ? isMoney(rowKind)
    ? <><Text style={{ color: semantic.success }}>{'Received ' + money(report.filtered_in_paise)}</Text>{' · '}<Text style={{ color: semantic.danger }}>{'Paid ' + money(report.filtered_out_paise)}</Text></>
    : rowKind === 'profit' ? 'Sales ' + money(report.filtered_paise) + ' · cost ' + money(report.summary.cost_paise)
    : (desktop || activeFilters || rowDetail ? 'Filtered total ' : 'Report total ') + money(report.filtered_paise) : null;
  const reportActions = [
    { id: 'close', label: 'Month close', Icon: CalendarCheck, disabled: false, action: openMonthClose },
    // Task 357: the month's profit in the owner's layout.
    ...(kitchenAccess.showAmounts ? [{ id: 'profit', label: 'Closing profit', Icon: TrendingUp, disabled: false, action: () => router.push({ pathname: '/central-kitchen/closing-profit', params: { from: dateRange.startDate, to: dateRange.endDate } } as never) }] : []),
    ...(kind === 'sales' && mayInvoices ? [{ id: 'invoices', label: 'Branch invoices', Icon: Receipt, disabled: false, action: () => router.push({ pathname: '/central-kitchen/invoices', params: { start: dateRange.startDate, end: dateRange.endDate, ...(partyId ? { party: partyId } : {}) } } as never) }] : []),
    ...(mayExport && Platform.OS === 'web' ? [{ id: 'export-xlsx', label: exporting ? 'Exporting report…' : 'Export Excel', Icon: FileSpreadsheet, disabled: loading || exporting || !report?.total_rows, action: () => void exportReport('xlsx') }] : []),
    ...(mayExport ? [{ id: 'export', label: exporting ? 'Exporting report…' : Platform.OS === 'web' ? 'Export CSV' : 'Share report', Icon: Download, disabled: loading || exporting || !report?.total_rows, action: () => void exportReport('csv') }] : []),
    { id: 'refresh', label: 'Refresh reports', Icon: RefreshCw, disabled: loading, action: () => setRefresh(value => value + 1) },
    { id: 'info', label: 'About these reports', Icon: Info, disabled: false, action: () => setNotesOpen(value => !value) },
  ];
  const tabRow = <View className="flex-row gap-1">
    <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', top: 0, left: 0, flexDirection: 'row', opacity: 0 }}>
      {tabs.map((tab, i) => <Text key={tab.id} onLayout={event => measureLabel(i)(event.nativeEvent.layout.width)} className="text-sm font-bold" style={{ flexShrink: 0 }}>{tab.label}</Text>)}
    </View>
    <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, borderRadius: 12, backgroundColor: colors.primary, ...tabSlide.style }} />
    {tabs.map((tab, i) => (
      <Pressable key={tab.id} accessibilityRole="tab" aria-selected={kind === tab.id} accessibilityState={{ selected: kind === tab.id }} onPress={() => chooseReport(tab.id)}
        onLayout={event => { tabLeft.current[i] = event.nativeEvent.layout.x; tabSlide.measure(i)(event); }}
        style={tabWidth ? { width: tabWidth } : undefined}
        className={'min-h-12 items-center justify-center rounded-xl border border-transparent px-3 active:opacity-70 web:focus-visible:border-primary ' + (kind === tab.id ? '' : 'hover:bg-accent-soft')}>
        <Text className={'text-sm font-bold ' + (kind === tab.id ? 'text-text-on-primary' : 'text-text-secondary')} numberOfLines={1}>{tab.label}</Text>
      </Pressable>
    ))}
  </View>;
  const listHeader = (
    <View className="gap-2" style={{ paddingTop: Math.max(insets.top, 8) }}>
      <View testID="kitchen-report-selector" className="flex-row items-center justify-between gap-2 rounded-xl bg-surface-elevated p-1">
        {desktop ? tabRow : <View className="min-w-0 flex-1">
          <ScrollView ref={tabScroll} horizontal showsHorizontalScrollIndicator={false} scrollEventThrottle={16} onScroll={onTabScroll}
            onLayout={event => { const width = event.nativeEvent.layout.width; setTabView(value => (value.width === width ? value : { ...value, width })); }}
            onContentSizeChange={content => setTabView(value => (value.content === content ? value : { ...value, content }))}>{tabRow}</ScrollView>
          {fadeLeft ? <LinearGradient pointerEvents="none" colors={[colors.surfaceElevated, colors.surfaceElevated + '00']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 28 }} /> : null}
          {fadeRight ? <LinearGradient pointerEvents="none" colors={[colors.surfaceElevated + '00', colors.surfaceElevated]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 28 }} /> : null}
        </View>}
        {desktop ? headerActions : null}
      </View>
      <View testID="kitchen-report-period" className={'gap-1 rounded-xl border border-border-soft bg-surface-elevated py-1 ' + (desktop ? 'px-3' : 'px-1')}>
        <View className="flex-row items-center justify-between gap-1">
          <View className="min-w-0 shrink">{inlineFilters ? monthControls : datePicker}</View>
          {toolbar ? <View className="min-w-0 shrink">{period}</View> : null}
          <View className="shrink-0 flex-row items-center gap-1">
            {inlineFilters && !currentMonth ? <Pressable accessibilityRole="button" onPress={() => changeMonth(today.slice(0, 7))} className={controls}><Text className="text-xs font-bold text-primary">This month</Text></Pressable> : null}
            {hasFilters(kind) ? <Pressable accessibilityRole="button" accessibilityLabel="Report filters" accessibilityState={{ expanded: filtersOpen }} onPress={() => setFiltersOpen(value => !value)} className={controls}>
              <Settings2 size={16} color={colors.primary} /><Text className="text-sm font-bold text-primary">{filtersOpen ? 'Hide filters' : 'Filters'}{activeFilters ? ' (' + activeFilters + ')' : ''}</Text>
            </Pressable> : null}
          </View>
        </View>
        {desktop && !toolbar ? <Text className="px-3 text-xs leading-4 text-text-secondary">{currentMonth ? 'Up to ' + kitchenRangeLabel({ startDate: today, endDate: today }) : 'Both dates included'}</Text> : null}
        <Reveal open={filtersOpen && hasFilters(kind)}><View className="gap-1">
        {filterSummary ? <Text className="text-xs leading-5 text-text-secondary">{filterSummary}</Text> : null}
        <View className={'mt-1 gap-2 ' + (inlineFilters ? 'flex-row' : '')}>
          {kind === 'sales' ? <>
            <ReportSelect compact={inlineFilters} label="Branch" value={partyId} options={filterOptions.branches} onChange={id => { setPartyId(id); setPage(0); }} emptyLabel="All branches" />
            <ReportSelect compact={inlineFilters} label="Item" value={itemId} options={filterOptions.items} onChange={id => { setItemId(id); setPage(0); }} emptyLabel="All items" />
          </> : kind === 'purchases' ? <>
            <ReportSelect compact={inlineFilters} label="Spending" value={includeExpenses ? 'all' : null} options={[{ id: 'all', label: 'Purchases + other expenses' }]} emptyLabel="Purchases only" onChange={id => { setIncludeExpenses(id === 'all'); setCategory(null); setPage(0); }} />
            <ReportSelect compact={inlineFilters} label="Category" value={category} options={filterOptions.categories} onChange={id => { setCategory(id); setPage(0); }} emptyLabel="All categories" />
            <ReportSelect compact={inlineFilters} label="Vendor" value={partyId} options={filterOptions.vendors} onChange={id => { setPartyId(id); setPage(0); }} emptyLabel="All vendors" />
          </> : null}
        </View>
        </View></Reveal>
      </View>
      {searchable ? <SearchBox value={find} onChange={setFind} placeholder={kind === 'sales' ? 'Search items or branches' : 'Search milk, gas, a vendor…'} /> : null}
      {kind === 'purchases' && !finding && kitchenAccess.can('setup.categories') ? <Pressable accessibilityRole="button" onPress={() => router.push('/central-kitchen/purchase-categories')} className={controls + ' self-start'}>
        <Text className="text-xs font-bold text-primary">Categories and particulars</Text>
      </Pressable> : null}
      {finding ? <>
        {found.error ? <Notice text={found.error} /> : null}
        {result && result.hits.length > 0 ? <FindTotals result={result} /> : null}
        {!result && !found.error ? <SkeletonRows count={4} height={44} label="Searching" /> : null}
      </> : <>
        {kind === 'profit' && summary ? <Animated.View style={[reportEnter, stale ? dim : null]}><ProfitStatement summary={summary} desktop={desktop} /></Animated.View> : null}
        {kind === 'profit' ? null : <Animated.View style={[reportEnter, stale ? dim : null]}><View testID="kitchen-report-kpis" className={stackedMetrics ? 'gap-2' : 'flex-row gap-2'}>
          {metrics.map(metric => <View key={metric.label} className={'min-w-0 rounded-xl border border-border-soft bg-surface-elevated py-2 ' + (desktop ? 'px-3 ' : 'px-2 ') + (stackedMetrics ? 'flex-row flex-wrap items-center justify-between gap-2' : 'flex-1 gap-1')}>
            <View className={'gap-1 ' + (desktop || stackedMetrics ? 'flex-row items-center' : '')}>
              {desktop ? <metric.Icon size={15} color={colors.primary} /> : null}
              <Text className="text-xs font-semibold leading-4 text-text-secondary">{metric.label}</Text>
            </View>
            <Text className={'text-base font-bold text-text-primary ' + (desktop ? '' : 'leading-5')} style={tabular}>{metric.value === undefined ? '—' : money(metric.value)}</Text>
          </View>)}
        </View></Animated.View>}
        {!desktop && rowKind === 'sales' && !rowDetail && report ? <Animated.View style={[reportEnter, stale ? dim : null]}><ItemSales rows={report.rows} totalPaise={report.summary.sales_paise} partial={report.total_rows > report.rows.length} /></Animated.View> : null}
      <Reveal open={notesOpen}><View className="gap-1 rounded-xl bg-surface-elevated p-3">
        <Text className="text-xs font-bold text-text-primary">{kitchenBranch().name}</Text>
        {!desktop ? period : null}
        <Text className="text-xs leading-5 text-text-secondary">{kind === 'profit'
          ? 'Profit = sales to branches − cost of goods sent − other expenses. Each send keeps the cost per unit of its day; sends from before a cost was set use today’s cost.'
          : 'Goods supplied are kitchen sales. Purchases include credit buys; see Profit for what the kitchen made.'}</Text>
        <Text className="text-xs leading-5 text-text-secondary">{kind === 'cash'
          ? 'Cash entries by entry date, with money moved to or from the bank. Opening balances are excluded.'
          : kind === 'bank'
          ? 'UPI and bank entries by entry date, with cash deposited or withdrawn. Opening balances are excluded.'
          : kind === 'profit'
          ? 'Purchases are not subtracted again: their cost is inside each finished good’s cost per unit. Set costs under Finished goods.'
          : kind === 'sales' ? 'Quantities keep their own units. Select a row to see its send entries.'
          : 'Select a category to see its entries. Later vendor payments are counted in Cash, not purchases.'}</Text>
      </View></Reveal>
      <View testID="kitchen-report-heading" className={desktop ? 'gap-1 rounded-xl bg-surface-elevated px-3 py-2' : 'gap-1 rounded-t-xl bg-surface-elevated px-3 py-1'}>
        <View pointerEvents="none" style={{ position: 'absolute', left: 12, right: 12, top: 0 }}><LoadingBar active={stale} /></View>
        <View className="flex-row items-center justify-between gap-1">
          <View className="min-w-0 flex-1">
            <Text accessibilityRole="header" className="text-sm font-bold leading-5 text-text-primary">{detail ? 'Recorded entries' : title}</Text>
            {!desktop && report ? <Text className="text-xs leading-4 text-text-secondary" style={[tabular, stale ? dim : null]}>{reportTotal}{' · '}{report.total_rows} {rowCountLabel}</Text> : null}
          </View>
          {desktop ? (mayExport ? exportButton : null) : <Pressable accessibilityRole="button" accessibilityLabel="Report actions" accessibilityState={{ expanded: actionsOpen }} onPress={() => setActionsOpen(true)} className={controls + ' shrink-0'}>
            {exporting ? <ActivityIndicator size="small" color={colors.primary} /> : <MoreHorizontal size={20} color={colors.primary} />}
          </Pressable>}
        </View>
        {detail ? <Pressable accessibilityRole="button" onPress={closeDetail} className={controls + ' mt-2 self-start'}><ChevronLeft size={16} color={colors.primary} /><Text className="text-sm font-bold text-primary">Back to breakdown</Text></Pressable> : null}
        {desktop && report ? <View className="mt-1 flex-row flex-wrap items-center justify-between gap-2 border-t border-border-soft pt-2">
          <Text className="text-sm font-bold text-text-primary" style={[tabular, stale ? dim : null]}>{reportTotal}</Text>
          <Text className="text-xs text-text-secondary">{report.total_rows} {rowCountLabel}</Text>
        </View> : null}
      </View>
      {exportError ? <Notice text={exportError} /> : null}
      {error ? <Notice text={error} action={<Pressable accessibilityRole="button" onPress={() => setRefresh(value => value + 1)} className={controls}><Text className="font-bold text-primary">Retry</Text></Pressable>} /> : null}
      {loading && !report ? <SkeletonRows count={5} height={44} label="Loading report" /> : null}
      {desktop && report?.rows.length ? <View className="flex-row gap-4 rounded-t-xl bg-surface-elevated px-4 pt-2">
        <Text className="min-w-0 flex-1 text-xs font-bold text-text-secondary">{rowKind === 'profit' ? 'Finished good' : salesColumns ? 'Branch' : rowDetail || isMoney(rowKind) ? 'Entry / source' : 'Category / source'}</Text>
        {salesColumns ? <Text className="min-w-0 flex-1 text-xs font-bold text-text-secondary">Item</Text> : null}
        {rowKind === 'profit' ? ['Quantity', 'Sales', 'Cost', 'Profit'].map(label => <Text key={label} className="w-28 text-right text-xs font-bold text-text-secondary">{label}</Text>) : <>
        <Text className={(salesColumns ? 'min-w-0 flex-1' : 'w-28') + ' text-right text-xs font-bold text-text-secondary'}>{rowKind === 'sales' ? 'Quantity' : 'Entries'}</Text>
        <Text className={(salesColumns ? 'min-w-0 flex-1' : 'w-32') + ' text-right text-xs font-bold text-text-secondary'}>{isMoney(rowKind) ? 'Received / paid' : 'Value'}</Text>
        </>}
      </View> : null}
      </>}
    </View>
  );
  return (
    <KScreen scroll={false}>
      <FlatList data={rows} keyExtractor={row => row.key} className={'w-full flex-1 self-center ' + (desktop ? 'max-w-[1120px] px-4' : 'max-w-[720px] px-3')}
        onLayout={event => setReportWidth(event.nativeEvent.layout.width)}
        ListHeaderComponent={listHeader} contentContainerStyle={{ paddingBottom: 32 }} keyboardShouldPersistTaps="handled"
        ListEmptyComponent={finding ? (result ? <View className="rounded-xl bg-surface-elevated"><Empty title="Nothing by that name" body="Try another word or a longer date range." /></View> : null) : !loading && !error ? <Animated.View style={reportEnter}><View className="rounded-xl bg-surface-elevated"><Empty title="No entries for this selection" body="Choose another month or clear the filters. New kitchen entries will appear here after you refresh." action={<Pressable accessibilityRole="button" onPress={resetFilters} className={controls}><Text className="font-bold text-primary">Clear filters</Text></Pressable>} /></View></Animated.View> : null}
        renderItem={({ item }) => 'hit' in item ? <FindRow hit={item.hit} /> : <Animated.View style={[reportEnter, stale ? dim : null]} pointerEvents={stale ? 'none' : 'auto'}>{rowKind === 'profit' ? <ProfitRow row={item.row} desktop={desktop} /> : <ReportRow row={item.row} desktop={desktop} availableWidth={reportWidth} detail={rowDetail} reportKind={rowKind} total={report?.filtered_paise ?? 0} onPress={() => inspect(item.row)} />}</Animated.View>}
        ListFooterComponent={!finding && report?.total_rows ? <View className="mt-3 flex-row items-center justify-between gap-2">
          <Pressable accessibilityRole="button" disabled={page === 0 || loading} onPress={() => setPage(value => value - 1)} className={controls + (page === 0 || loading ? ' opacity-40' : '')}><Text className="font-bold text-primary">Previous</Text></Pressable>
          <Text className="text-xs text-text-secondary">Page {page + 1} of {Math.ceil(report.total_rows / KITCHEN_REPORT_PAGE_SIZE)}</Text>
          <Pressable accessibilityRole="button" disabled={(page + 1) * KITCHEN_REPORT_PAGE_SIZE >= report.total_rows || loading} onPress={() => setPage(value => value + 1)} className={controls + ((page + 1) * KITCHEN_REPORT_PAGE_SIZE >= report.total_rows || loading ? ' opacity-40' : '')}><Text className="font-bold text-primary">Next</Text></Pressable>
        </View> : null} />
      <Modal visible={actionsOpen && !desktop} transparent animationType="fade" onRequestClose={() => setActionsOpen(false)}>
        <View className="flex-1 items-center justify-center px-4" style={{ backgroundColor: colors.overlay, paddingTop: Math.max(insets.top, 8), paddingBottom: Math.max(insets.bottom, 8) }}>
          <Pressable accessible={false} tabIndex={-1} onPress={() => setActionsOpen(false)} className="absolute inset-0" />
          <View accessibilityViewIsModal className="max-h-[88%] w-full max-w-[372px] rounded-2xl bg-surface-elevated p-3">
            <View className="flex-row items-center justify-between gap-2">
              <Text accessibilityRole="header" className="text-base font-bold text-text-primary">Report actions</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close report actions" onPress={() => setActionsOpen(false)} className={controls}><X size={20} color={colors.textSecondary} /></Pressable>
            </View>
            <FlatList data={reportActions} keyExtractor={item => item.id} className="shrink" keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => <Pressable accessibilityRole="button" accessibilityState={{ disabled: item.disabled }} disabled={item.disabled}
                onPress={() => { setActionsOpen(false); item.action(); }} className={'min-h-12 flex-row items-center gap-3 rounded-xl px-3 py-3 hover:bg-accent-soft active:bg-accent-soft web:focus-visible:border web:focus-visible:border-primary ' + (item.disabled ? 'opacity-40' : '')}>
                <item.Icon size={18} color={colors.primary} /><Text className="min-w-0 flex-1 text-sm font-semibold text-primary">{item.label}</Text>
              </Pressable>} />
          </View>
        </View>
      </Modal>
    </KScreen>
  );
}

function ReportRow({ row, desktop, availableWidth, detail, reportKind, total, onPress }: { row: KitchenReportRow; desktop: boolean; availableWidth: number; detail: boolean; reportKind: KitchenReportKind; total: number; onPress: () => void }) {
  const interactive = !detail && !isMoney(reportKind);
  const salesColumns = desktop && reportKind === 'sales' && !detail;
  const title = row.kind === 'category' ? row.category ?? 'Uncategorized' : row.item ? row.party + ' · ' + row.item : row.party;
  const subtitle = [row.date, row.source, row.category && row.kind !== 'category' ? row.category : null, row.payment, row.mode?.toUpperCase()].filter(Boolean).join(' · ');
  const secondary = row.quantity !== null ? row.quantity.toLocaleString('en-IN', { maximumFractionDigits: 3 }) + ' ' + (row.unit ?? '') : row.documents + ' ' + (row.documents === 1 ? 'entry' : 'entries');
  const value = isMoney(reportKind) ? (row.money_in_paise > 0 ? 'Received ' + money(row.money_in_paise) : 'Paid ' + money(row.money_out_paise)) : money(row.amount_paise);
  const figures = <>
    <View className={salesColumns ? 'min-w-0 flex-1 items-end' : 'w-28 items-end'}>
      <Text className="text-sm text-text-secondary" style={tabular}>{secondary}</Text>
    </View>
    <View className={salesColumns ? 'min-w-0 flex-1 items-end' : 'w-32 items-end'}>
      <Text className="text-sm font-bold" style={{ ...tabular, color: isMoney(reportKind) ? row.money_in_paise > 0 ? semantic.success : semantic.danger : colors.textPrimary }}>{value}</Text>
      {row.kind === 'category' ? <Text className="mt-1 text-xs text-text-secondary" style={tabular}>{total > 0 ? (row.amount_paise / total * 100).toFixed(1) : '0.0'}% of selection</Text> : null}
    </View>
  </>;
  const desktopBody = (
    <>
      <View className="min-w-0 flex-1">
        <Text className="text-sm font-bold text-text-primary">{salesColumns ? row.party : title}</Text>
        {!salesColumns ? <Text className="text-xs leading-4 text-text-secondary">{subtitle}</Text> : null}
        {row.kind === 'category' ? <View className="mt-1 h-1 max-w-[240px] overflow-hidden rounded-full bg-surface-tint"><View className="h-full rounded-full bg-primary" style={{ width: total > 0 ? Math.min(100, row.amount_paise / total * 100) + '%' as `${number}%` : '0%' }} /></View> : null}
      </View>
      {salesColumns ? <View className="min-w-0 flex-1"><Text className="text-sm font-bold text-text-primary">{row.item}</Text><Text className="text-xs leading-4 text-text-secondary">{subtitle}</Text></View> : null}
      {figures}
    </>
  );
  const mobileValue = isMoney(reportKind) ? money(row.money_in_paise > 0 ? row.money_in_paise : row.money_out_paise) : money(row.amount_paise);
  const categoryShare = (total > 0 ? row.amount_paise / total * 100 : 0).toFixed(1) + '% of selection';
  const mobileSubtitle = row.kind === 'category' ? secondary + ' · ' + categoryShare
    : !detail && reportKind === 'sales' ? row.party : [row.item ? row.party : null, subtitle].filter(Boolean).join(' · ');
  const mobileSecondary = isMoney(reportKind) ? row.money_in_paise > 0 ? 'Received' : 'Paid' : row.quantity !== null ? secondary : null;
  // Grow into a full-width figure row for exact large values instead of truncating or shrinking.
  const stackedRow = !desktop && Math.max(mobileValue.length * 9, (mobileSecondary?.length ?? 0) * 7) > (availableWidth - 48) * 0.44;
  const mobileBody = <>
    <View className={stackedRow ? 'min-w-0' : 'min-w-0 flex-1'}>
      <Text className="text-sm font-bold leading-5 text-text-primary">{row.kind === 'category' ? title : row.item ?? row.party}</Text>
      {mobileSubtitle ? <Text className="text-xs leading-4 text-text-secondary">{mobileSubtitle}</Text> : null}
    </View>
    <View className={stackedRow ? 'min-w-0 flex-row flex-wrap items-center justify-between gap-2' : 'min-w-0 max-w-[44%] shrink-0 items-end'}>
      <Text className="text-sm font-bold leading-5" style={{ ...tabular, color: isMoney(reportKind) ? row.money_in_paise > 0 ? semantic.success : semantic.danger : colors.textPrimary }}>{mobileValue}</Text>
      {mobileSecondary ? <Text className="text-xs leading-4 text-text-secondary" style={tabular}>{mobileSecondary}</Text> : null}
    </View>
  </>;
  const body = desktop ? desktopBody : mobileBody;
  const classes = 'border-b border-border-soft bg-surface-elevated py-2 ' + (desktop ? 'min-h-[52px] flex-row items-center gap-4 px-4' : 'min-h-[62px] px-3 ' + (stackedRow ? 'gap-2' : 'flex-row items-center gap-3'));
  return interactive ? <Pressable testID="kitchen-report-row" onPress={onPress} accessibilityRole="button" accessibilityLabel={'View entries for ' + title} className={classes + ' hover:bg-accent-soft active:bg-accent-soft web:focus-visible:border web:focus-visible:border-primary'}>{body}</Pressable> : <View testID="kitchen-report-row" className={classes}>{body}</View>;
}

/** The period's profit as a short statement: what came in, what it cost, what is left. */
function ProfitStatement({ summary, desktop }: { summary: KitchenReport['summary']; desktop: boolean }) {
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
function ProfitRow({ row, desktop }: { row: KitchenReportRow; desktop: boolean }) {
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
