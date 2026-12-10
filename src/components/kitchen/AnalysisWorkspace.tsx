/**
 * Task 362 (the owner's ask): Analysis is three tabs: Income, Expense and Profit. Income and
 * Expense each have their own filters, then the total split the way you choose (tap a line to look
 * inside it), then the entries behind it day by day. The cash and bank books open from the menu.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Platform, Pressable, Share, View, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Banknote, CalendarCheck, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, FileSpreadsheet, Landmark, Receipt, RefreshCw, Tags, TrendingUp } from 'lucide-react-native';
import { ProfitRow, ProfitStatement } from '@/components/kitchen/ProfitReport';
import { Text } from '@/components/ui/Typography';
import { ReportDateRange } from '@/components/kitchen/ReportDateRange';
import { ReportSelect } from '@/components/kitchen/ReportSelect';
import { Empty, KScreen, LinkButton, LoadingBar, MoreMenu, Notice, SearchBox, Segmented, SkeletonRows, ValueRow, type MenuItem } from '@/components/kitchen/ui';
import { colors } from '@/lib/pos/brand';
import { fetchKitchenRoster } from '@/lib/pos/kitchen-attendance-service';
import { fetchKitchenEntries, fetchKitchenItems, fetchKitchenParties } from '@/lib/pos/kitchen-service';
import { fetchKitchenReport, KITCHEN_REPORT_PAGE_SIZE } from '@/lib/pos/kitchen-analytics-service';
import type { KitchenReport } from '@/lib/pos/kitchen-analytics-types';
import { kitchenMonthRange, kitchenReportCsv, kitchenReportSheets, kitchenToday, shiftKitchenMonth, type KitchenDateRange } from '@/lib/pos/kitchen-analytics-utils';
import {
  PAID_BY_LABEL, analysisCsv, analysisDays, analysisEntries, analysisHeadline, analysisOptions, analysisSheets, analysisTotal,
  breakdown, entryTitle, filterAnalysis, quantityText,
  type AnalysisEntry, type AnalysisFilter, type AnalysisListItem, type AnalysisSide, type BreakdownBy, type ExpenseGroup, type PaidBy, type Slice,
} from '@/lib/pos/kitchen-analysis-utils';
import { figureSize, formatDayLabel, formatMoney, formatQty } from '@/lib/pos/kitchen-utils';
import { useKitchenAccess, useKitchenData } from '@/lib/pos/use-kitchen-store';
import { downloadWorkbook } from '@/lib/pos/xlsx-export';

const tabular = { fontVariant: ['tabular-nums' as const] };
const control = 'min-h-12 min-w-12 flex-row items-center justify-center gap-2 rounded-xl px-3 hover:bg-accent-soft active:opacity-60 web:focus-visible:border web:focus-visible:border-primary';
/** Coming back to the page reads again only when what it holds is older than this. */
const STALE_MS = 30_000;
const TOP_SLICES = 6;

type Tab = 'income' | 'expense' | 'profit';
type Income = 'sales' | 'received';
type Loaded = { key: string; entries: AnalysisEntry[] };

/** Every entry of the chosen dates, with the names they need, including removed ones. */
function useAnalysisEntries(range: KitchenDateRange, refresh: number): { data: AnalysisEntry[] | null; loading: boolean; error: string | null } {
  const key = `${range.startDate}:${range.endDate}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    void Promise.all([
      fetchKitchenEntries({ from: range.startDate, to: range.endDate, types: ['sent', 'carried', 'received', 'bought', 'spent'] }),
      fetchKitchenItems(true),
      fetchKitchenParties(undefined, true),
      fetchKitchenRoster(),
    ]).then(([entries, items, parties, roster]) => {
      if (!live) return;
      setLoading(false);
      // A login without the staff list still gets the figures; only the names are missing.
      const failed = entries.error ?? items.error ?? parties.error;
      if (failed || !entries.data || !items.data || !parties.data) { setError(failed ?? 'Unable to load the entries.'); return; }
      setLoaded({
        key,
        entries: analysisEntries(entries.data, {
          items: new Map(items.data.map((i) => [i.id, i])),
          parties: new Map(parties.data.map((p) => [p.id, p])),
          staff: new Map((roster.data ?? []).map((r) => [r.id, r.name])),
        }),
      });
    });
    return () => { live = false; };
  }, [key, range.startDate, range.endDate, refresh]);
  // The last dates stay on screen, dimmed, while the next ones load.
  return { data: loaded && (loaded.key === key || loading) ? loaded.entries : null, loading, error };
}

/** Profit comes from the database, which knows what each send cost on its day. */
function useProfit(range: KitchenDateRange, page: number, refresh: number): { report: KitchenReport | null; loading: boolean; error: string | null } {
  const key = `${range.startDate}:${range.endDate}`;
  const [loaded, setLoaded] = useState<{ key: string; report: KitchenReport } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void fetchKitchenReport({ month: range.startDate.slice(0, 7), ...range, report: 'profit', page }, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (!result.data || result.error) { setError(result.error ?? 'Unable to load the profit.'); return; }
      setLoaded({ key, report: result.data });
    });
    return () => controller.abort();
  }, [key, range, page, refresh]);
  return { report: loaded && (loaded.key === key || loading) ? loaded.report : null, loading, error };
}

function TabCard({ label, caption, value, on, onPress }: { label: string; caption?: string; value: string; on: boolean; onPress: () => void }) {
  const [width, setWidth] = useState(0);
  return (
    <Pressable accessibilityRole="tab" aria-selected={on} accessibilityState={{ selected: on }} accessibilityLabel={`${label}: ${value}`} onPress={onPress}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      className={`min-w-0 flex-1 gap-0.5 rounded-2xl border px-3 py-2.5 web:focus-visible:border-primary ${on ? 'border-primary bg-primary' : 'border-border-soft bg-surface-elevated hover:bg-accent-soft active:bg-accent-soft'}`}>
      <Text className={`text-sm font-bold ${on ? 'text-text-on-primary' : 'text-text-secondary'}`}>{label}</Text>
      <Text className={`font-extrabold ${on ? 'text-text-on-primary' : 'text-text-primary'}`} numberOfLines={1}
        style={{ ...tabular, fontSize: width ? figureSize(value, 26, Math.floor((width - 24) / 14), 15) : 20, lineHeight: 32 }}>{value}</Text>
      {caption ? <Text className={`text-xs font-semibold ${on ? 'text-text-on-primary' : 'text-text-secondary'}`} numberOfLines={1}>{caption}</Text> : null}
    </Pressable>
  );
}

function SliceRow({ slice, total, top, on, money, onPress }: { slice: Slice; total: number; top: number; on: boolean; money: (paise: number) => string; onPress: () => void }) {
  const share = total > 0 ? Math.round(slice.paise / total * 100) : 0;
  return (
    <Pressable testID="analysis-slice" accessibilityRole="button" aria-selected={on} accessibilityState={{ selected: on }}
      accessibilityLabel={`${slice.label}: ${money(slice.paise)}${on ? '. Showing only this' : ''}`} onPress={onPress}
      className={`min-h-12 justify-center rounded-xl px-2.5 py-2 web:focus-visible:border web:focus-visible:border-primary ${on ? 'bg-surface-tint' : 'hover:bg-accent-soft active:bg-accent-soft'}`}>
      <View className="flex-row items-baseline gap-2">
        <Text className="min-w-0 flex-1 text-sm font-bold text-text-primary" numberOfLines={1}>{slice.label}</Text>
        <Text className="text-sm font-extrabold text-text-primary" style={tabular}>{money(slice.paise)}</Text>
      </View>
      <View className="mt-1.5 flex-row items-center gap-2">
        <View className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-tint">
          <View className="h-full rounded-full bg-primary" style={{ width: `${top > 0 ? Math.max(2, Math.round(slice.paise / top * 100)) : 0}%` }} />
        </View>
        <Text className="min-w-[36px] text-right text-xs font-semibold text-text-secondary" style={tabular}>{share}%</Text>
      </View>
      {slice.qty ? <Text className="text-xs font-semibold text-text-secondary" style={tabular}>{slice.qty}</Text> : null}
    </Pressable>
  );
}

function EntryRow({ entry, columns, open, money, onToggle }: { entry: AnalysisEntry; columns: boolean; open: boolean; money: (paise: number) => string; onToggle: () => void }) {
  const title = entryTitle(entry);
  const paid = entry.paidBy ? PAID_BY_LABEL[entry.paidBy] : '';
  const place = entry.subcategory ? `${entry.category} › ${entry.subcategory}` : entry.category ?? '';
  const extra = [entry.shared ? 'Shared with branches' : '', entry.note].filter(Boolean).join(' · ');
  const expandable = entry.parts.length > 1 || extra !== '';
  const only = entry.parts.length === 1 ? entry.parts[0] : null;
  const qty = only && only.qty !== null && only.unit ? formatQty(only.qty, only.unit) : '';
  const detail = entry.side === 'received'
    ? paid
    : [entry.kind, entry.party, place === title ? '' : place, paid === 'Pay later' ? paid : ''].filter(Boolean).join(' · ');
  const chevron = expandable ? (open ? <ChevronUp size={14} color={colors.textSecondary} /> : <ChevronDown size={14} color={colors.textSecondary} />) : null;
  const body = columns ? (
    <View className="min-h-11 flex-row items-center gap-3">
      <View className="min-w-0 flex-1 flex-row items-center gap-1">
        <Text className="shrink text-sm font-bold text-text-primary" numberOfLines={1}>{title}</Text>
        {chevron}
      </View>
      <Text className="w-36 text-sm text-text-secondary" numberOfLines={1}>{entry.side === 'received' ? '' : entry.party || '—'}</Text>
      {entry.side === 'expense' ? <Text className="w-40 text-sm text-text-secondary" numberOfLines={1}>{entry.kind} · {place}</Text> : <Text className="w-40 text-sm text-text-secondary" numberOfLines={1}>{entry.kind}</Text>}
      {entry.side === 'sales' ? null : <Text className="w-20 text-sm text-text-secondary" numberOfLines={1}>{paid || '—'}</Text>}
      <View className="w-28 items-end">
        <Text className="text-sm font-extrabold text-text-primary" style={tabular}>{money(entry.paise)}</Text>
        {qty ? <Text className="text-xs text-text-secondary" style={tabular}>{qty}</Text> : null}
      </View>
    </View>
  ) : (
    <View className="min-h-12 flex-row items-center gap-3">
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center gap-1">
          <Text className="shrink text-[15px] font-bold text-text-primary" numberOfLines={1}>{title}</Text>
          {chevron}
        </View>
        {detail ? <Text className="text-xs font-semibold leading-4 text-text-secondary" numberOfLines={2}>{detail}</Text> : null}
      </View>
      <View className="items-end">
        <Text className="text-[15px] font-extrabold text-text-primary" style={tabular}>{money(entry.paise)}</Text>
        {qty ? <Text className="text-xs font-semibold text-text-secondary" style={tabular}>{qty}</Text> : null}
      </View>
    </View>
  );
  const lines = open && expandable ? (
    <View className="mb-1 mt-1 rounded-xl bg-surface-tint px-3 py-1">
      {entry.parts.length > 1 ? entry.parts.map((p, i) => (
        <View key={p.key + i} className="flex-row items-center gap-3 py-1.5">
          <Text className="min-w-0 flex-1 text-[13px] font-semibold text-text-primary" numberOfLines={1}>{p.name}</Text>
          {p.qty !== null && p.unit ? <Text className="text-xs font-semibold text-text-secondary" style={tabular}>{formatQty(p.qty, p.unit)}</Text> : null}
          <Text className="min-w-[72px] text-right text-[13px] font-bold text-text-primary" style={tabular}>{money(p.paise)}</Text>
        </View>
      )) : null}
      {extra ? <Text className="py-1.5 text-xs font-semibold text-text-secondary">{extra}</Text> : null}
    </View>
  ) : null;
  const frame = 'border-t border-border-soft bg-surface-elevated px-3 py-1.5';
  if (!expandable) return <View testID="analysis-entry" className={frame}>{body}</View>;
  return (
    <Pressable testID="analysis-entry" accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${title}, ${money(entry.paise)}`} onPress={onToggle}
      className={frame + ' hover:bg-accent-soft active:bg-accent-soft web:focus-visible:border-primary'}>
      {body}
      {lines}
    </Pressable>
  );
}

export function AnalysisWorkspace() {
  const insets = useSafeAreaInsets();
  const access = useKitchenAccess();
  const books = useKitchenData();
  const screen = useWindowDimensions();
  const [width, setWidth] = useState(screen.width);
  // Two columns once there is room beside the sidebar; the entries get table columns when wider still.
  const wide = Platform.OS === 'web' && width >= 860;
  const columns = wide && width >= 1040;
  const today = kitchenToday();
  const [range, setRange] = useState<KitchenDateRange>(() => kitchenMonthRange(today.slice(0, 7), today));
  const month = range.startDate.slice(0, 7);

  const [tab, setTab] = useState<Tab>('income');
  const [income, setIncome] = useState<Income>('sales');
  const [group, setGroup] = useState<ExpenseGroup | 'all'>('all');
  const [category, setCategory] = useState<string | null>(null);
  const [partyId, setPartyId] = useState<string | null>(null);
  const [item, setItem] = useState<string | null>(null);
  const [paidBy, setPaidBy] = useState<PaidBy | null>(null);
  const [query, setQuery] = useState('');
  const [splitBy, setSplitBy] = useState<BreakdownBy | null>(null);
  const [allSlices, setAllSlices] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const { data, loading, error } = useAnalysisEntries(range, refresh);
  const readAt = useRef(Date.now());
  useEffect(() => { if (!loading) readAt.current = Date.now(); }, [loading]);
  useFocusEffect(useCallback(() => { if (Date.now() - readAt.current > STALE_MS) setRefresh((n) => n + 1); }, []));

  const [profitPage, setProfitPage] = useState(0);
  const profit = useProfit(range, profitPage, refresh);
  const side: AnalysisSide = tab === 'expense' ? 'expense' : income;
  const clearPicks = (): void => { setCategory(null); setPartyId(null); setItem(null); setPaidBy(null); setSplitBy(null); setAllSlices(false); setOpenId(null); };
  const clear = (): void => { clearPicks(); setQuery(''); };
  const chooseTab = (next: Tab): void => { if (next === tab) return; clear(); setTab(next); };
  const changeRange = (next: KitchenDateRange): void => { setCategory(null); setPartyId(null); setItem(null); setPaidBy(null); setOpenId(null); setProfitPage(0); setRange(next); };
  const changeMonth = (next: string): void => changeRange(kitchenMonthRange(next, today));

  const entries = useMemo(() => data ?? [], [data]);
  const headline = useMemo(() => analysisHeadline(entries), [entries]);
  const filter: AnalysisFilter = { side, group: tab === 'expense' && group !== 'all' ? group : null, category, partyId, item, paidBy, query };
  const shown = useMemo(() => filterAnalysis(entries, { side, group: tab === 'expense' && group !== 'all' ? group : null, category, partyId, item, paidBy, query }),
    [entries, side, tab, group, category, partyId, item, paidBy, query]);
  // The dropdowns offer what this side holds, whatever else is already chosen.
  const sideEntries = useMemo(() => filterAnalysis(entries, { side, group: tab === 'expense' && group !== 'all' ? group : null, category: null, partyId: null, item: null, paidBy: null, query: '' }),
    [entries, side, tab, group]);
  const total = analysisTotal(shown);
  const splits: readonly { value: BreakdownBy; label: string }[] = side === 'expense'
    ? [{ value: 'category', label: 'Category' }, { value: 'item', label: 'Item' }, { value: 'party', label: 'Vendor' }]
    : side === 'sales' ? [{ value: 'party', label: 'Branch' }, { value: 'item', label: 'Item' }]
      : [{ value: 'party', label: 'Branch' }, { value: 'paidBy', label: 'Paid by' }];
  const by = splits.find((s) => s.value === splitBy)?.value ?? splits[0].value;
  const slices = useMemo(() => breakdown(shown, by), [shown, by]);
  const listed = useMemo(() => analysisDays(shown), [shown]);
  const quantities = item || query.trim() ? quantityText(shown.flatMap((e) => e.parts)) : '';
  const filtered = !!(filter.category || filter.partyId || filter.item || filter.paidBy || query.trim());

  const money = (paise: number): string => (access.showAmounts ? formatMoney(paise / 100) : '—');
  const count = (n: number): string => `${n} ${n === 1 ? 'entry' : 'entries'}`;
  const chosen = (key: string): boolean => (by === 'category' ? category : by === 'party' ? partyId : by === 'item' ? item : paidBy) === key;
  /** A tap on a line shows only that, split by the next most useful thing; a second tap undoes it. */
  const pick = (key: string): void => {
    if (!key) return;
    const next = chosen(key) ? null : key;
    if (by === 'category') setCategory(next);
    else if (by === 'party') setPartyId(next);
    else if (by === 'item') setItem(next);
    else setPaidBy(next as PaidBy | null);
    if (next && by !== 'paidBy') setSplitBy(by === 'item' ? 'party' : side === 'received' ? 'paidBy' : 'item');
    setAllSlices(false);
    setOpenId(null);
  };

  const title = tab === 'profit' ? 'Profit by item' : tab === 'income' ? (income === 'sales' ? 'Sales to branches' : 'Money received') : group === 'all' ? 'Expense' : group === 'bought' ? 'Bought' : 'Spent';
  const mayExport = access.can('reports.export') && access.showAmounts;
  const exportShown = async (format: 'csv' | 'xlsx'): Promise<void> => {
    if (exporting || (tab === 'profit' ? !profit.report?.total_rows : shown.length === 0)) return;
    setExporting(true);
    setExportError(null);
    try {
      const name = `kitchen-${title.toLowerCase().replace(/\s+/g, '-')}-${range.startDate}-to-${range.endDate}`;
      // Profit's export is the database's own, with every row.
      const asked = { month, ...range, report: 'profit' as const };
      const every = tab === 'profit' ? await fetchKitchenReport(asked, undefined, true) : null;
      if (every && !every.data) { setExportError(every.error ?? 'Unable to export. Please try again.'); return; }
      if (format === 'xlsx') { await downloadWorkbook(name + '.xlsx', every?.data ? kitchenReportSheets(every.data, asked) : analysisSheets(shown, title, range)); return; }
      const csv = every?.data ? kitchenReportCsv(every.data, asked) : analysisCsv(shown, title, range);
      if (Platform.OS === 'web') {
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = name + '.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else await Share.share({ title: `Kitchen ${title}`, message: csv });
    } catch {
      setExportError('Unable to export. Please try again.');
    } finally {
      setExporting(false);
    }
  };

  const open = (pathname: string, params: Record<string, string>): void => { router.push({ pathname, params } as never); };
  const dates = { from: range.startDate, to: range.endDate };
  const mayInvoices = access.can('invoices.create') || access.can('invoices.receive') || access.can('invoices.cancel');
  const menu: MenuItem[] = [
    { label: 'Cash book', icon: Banknote, onPress: () => open('/central-kitchen/books', { report: 'cash', ...dates }) },
    { label: 'Bank book', icon: Landmark, onPress: () => open('/central-kitchen/books', { report: 'bank', ...dates }) },
    ...(access.showAmounts ? [{ label: 'Closing profit', icon: TrendingUp, onPress: () => open('/central-kitchen/closing-profit', dates) }] : []),
    { label: 'Month close', icon: CalendarCheck, onPress: () => open('/central-kitchen/month-close', dates) },
    ...(tab === 'income' && mayInvoices ? [{ label: 'Branch invoices', icon: Receipt, onPress: () => open('/central-kitchen/invoices', { start: range.startDate, end: range.endDate }) }] : []),
    ...(tab === 'expense' && access.can('setup.categories') ? [{ label: 'Categories', icon: Tags, onPress: () => open('/central-kitchen/purchase-categories', {}) }] : []),
    ...(mayExport && Platform.OS === 'web' ? [{ label: 'Export Excel', icon: FileSpreadsheet, onPress: () => void exportShown('xlsx') }] : []),
    ...(mayExport ? [{ label: Platform.OS === 'web' ? 'Export CSV' : 'Share', icon: Download, onPress: () => void exportShown('csv') }] : []),
    { label: 'Refresh', icon: RefreshCw, onPress: () => setRefresh((n) => n + 1) },
  ];

  const currentMonth = month >= today.slice(0, 7);
  const period = (
    <View className="flex-row items-center gap-1" style={{ paddingTop: Math.max(insets.top, 8) }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Previous month" onPress={() => changeMonth(shiftKitchenMonth(month, -1))} className={control}><ChevronLeft size={18} color={colors.primary} /></Pressable>
      <View className="min-w-0 max-w-[260px] shrink"><ReportDateRange value={range} onChange={changeRange} /></View>
      <Pressable accessibilityRole="button" accessibilityLabel="Next month" accessibilityState={{ disabled: currentMonth }} disabled={currentMonth} onPress={() => changeMonth(shiftKitchenMonth(month, 1))} className={control + (currentMonth ? ' opacity-40' : '')}><ChevronRight size={18} color={colors.primary} /></Pressable>
      <View className="ml-auto flex-row items-center gap-1">
        {wide ? <Pressable accessibilityRole="button" onPress={() => open('/central-kitchen/month-close', dates)} className={control}><CalendarCheck size={16} color={colors.primary} /><Text className="text-sm font-bold text-primary">Month close</Text></Pressable> : null}
        <MoreMenu label="More reports" items={menu} />
      </View>
    </View>
  );

  const incomeValue = data ? money(headline.sales) : '…';
  const expenseValue = data ? money(headline.bought + headline.spent) : '…';
  const summary = profit.report?.summary;
  const profitPaise = summary ? summary.sales_paise - summary.cost_paise - summary.expenses_paise : null;
  const tabs = (
    <View accessibilityRole="tablist" className="flex-row gap-2" testID="analysis-tabs">
      <TabCard label="Income" value={incomeValue} caption={wide && data ? `Received ${money(headline.received)}` : undefined} on={tab === 'income'} onPress={() => chooseTab('income')} />
      <TabCard label="Expense" value={expenseValue} caption={wide && data ? `Bought ${money(headline.bought)} · Spent ${money(headline.spent)}` : undefined} on={tab === 'expense'} onPress={() => chooseTab('expense')} />
      {access.showAmounts ? (
        <TabCard label="Profit" value={profitPaise === null ? '…' : money(profitPaise)} on={tab === 'profit'} onPress={() => chooseTab('profit')}
          caption={wide && summary && profitPaise !== null ? (summary.sales_paise > 0 ? `${Math.round(profitPaise / summary.sales_paise * 100)}% of sales` : 'No sales yet') : undefined} />
      ) : null}
    </View>
  );

  const kind = tab === 'expense' ? (
    <Segmented options={[{ value: 'all', label: 'All' }, { value: 'bought', label: 'Bought' }, { value: 'spent', label: 'Spent' }]} value={group}
      onChange={(v) => { clearPicks(); setGroup(v); }} />
  ) : (
    <Segmented options={[{ value: 'sales', label: 'Sales' }, { value: 'received', label: 'Received' }]} value={income}
      onChange={(v) => { clearPicks(); setIncome(v); }} />
  );
  const select = (label: string, value: string | null, by: BreakdownBy, onChange: (id: string | null) => void, all: string) => (
    <ReportSelect key={label} toolbar label={label} value={value} options={analysisOptions(sideEntries, by)} emptyLabel={all}
      triggerText={value ? undefined : label} onChange={(id) => { onChange(id); setOpenId(null); }} />
  );
  const selects = (
    <View className="flex-row gap-2" testID="analysis-filters">
      {side === 'expense' ? [
        select('Category', category, 'category', setCategory, 'All categories'),
        select('Vendor', partyId, 'party', setPartyId, 'All vendors'),
        select('Paid by', paidBy, 'paidBy', (id) => setPaidBy(id as PaidBy | null), 'Any way'),
      ] : side === 'sales' ? [
        select('Branch', partyId, 'party', setPartyId, 'All branches'),
        select('Item', item, 'item', setItem, 'All items'),
      ] : [
        select('Branch', partyId, 'party', setPartyId, 'All branches'),
        select('Paid by', paidBy, 'paidBy', (id) => setPaidBy(id as PaidBy | null), 'Any way'),
      ]}
    </View>
  );
  const search = <SearchBox value={query} onChange={(v) => { setQuery(v); setOpenId(null); }} placeholder={side === 'expense' ? 'Search milk, gas, a vendor…' : side === 'sales' ? 'Search items or branches' : 'Search branches'} />;

  const result = data ? (
    <View className="min-h-11 flex-row items-center justify-between gap-2 px-1" accessibilityLiveRegion="polite" testID="analysis-total">
      <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-2">
        <Text className="text-xl font-extrabold text-text-primary" style={tabular}>{money(total)}</Text>
        <Text className="text-[13px] font-semibold text-text-secondary">{[title, count(shown.length), quantities].filter(Boolean).join(' · ')}</Text>
      </View>
      {filtered ? <LinkButton label="Clear filters" onPress={clear} /> : null}
    </View>
  ) : null;

  const shownSlices = allSlices ? slices : slices.slice(0, TOP_SLICES);
  const split = data && shown.length > 0 ? (
    <View className="gap-1 rounded-2xl border border-border-soft bg-surface-elevated p-1.5" testID="analysis-split">
      <Segmented options={splits} value={by} onChange={(v) => { setSplitBy(v); setAllSlices(false); }} />
      <View>
        {shownSlices.map((slice) => (
          <SliceRow key={slice.key || slice.label} slice={slice} total={total} top={slices[0]?.paise ?? 0} on={chosen(slice.key)} money={money} onPress={() => pick(slice.key)} />
        ))}
      </View>
      {slices.length > TOP_SLICES ? (
        <View className="items-center"><LinkButton label={allSlices ? 'Show fewer' : `Show all ${slices.length}`} onPress={() => setAllSlices((v) => !v)} /></View>
      ) : null}
    </View>
  ) : null;

  const notices = (
    <>
      <LoadingBar active={loading && !!data} />
      {error ? <Notice text={error} action={<LinkButton label="Retry" onPress={() => setRefresh((n) => n + 1)} />} /> : null}
      {exportError ? <Notice text={exportError} /> : null}
    </>
  );
  const empty = !data ? (loading ? <SkeletonRows count={5} height={48} label="Loading analysis" /> : null) : (
    <View className="rounded-2xl bg-surface-elevated">
      <Empty title={filtered ? 'Nothing matches' : tab === 'income' ? 'No income in these dates' : 'No expense in these dates'}
        body={filtered ? undefined : 'Choose another month.'}
        action={filtered ? <LinkButton label="Clear filters" onPress={clear} /> : undefined} />
    </View>
  );
  const row = ({ item: line }: { item: AnalysisListItem }) => (
    <View style={loading ? { opacity: 0.45 } : undefined}>
      {line.type === 'day' ? (
        <View className="flex-row items-center justify-between rounded-t-xl bg-surface-tint px-3 py-1.5" style={{ marginTop: 8 }}>
          <Text className="text-xs font-extrabold text-text-secondary">{formatDayLabel(line.date, today)}</Text>
          <Text className="text-xs font-extrabold text-text-secondary" style={tabular}>{money(line.paise)}</Text>
        </View>
      ) : (
        <EntryRow entry={line.entry} columns={columns} open={openId === line.entry.id} money={money} onToggle={() => setOpenId((id) => (id === line.entry.id ? null : line.entry.id))} />
      )}
    </View>
  );

  if (books.loaded && !access.can('reports.view')) {
    return <KScreen><Empty title="Your login cannot see reports" body="Ask the owner." /></KScreen>;
  }

  const profitColumns = wide;
  const profitHeader = (
    <View className="gap-2.5 pb-2">
      {period}
      {tabs}
      <LoadingBar active={profit.loading && !!profit.report} />
      {profit.error ? <Notice text={profit.error} action={<LinkButton label="Retry" onPress={() => setRefresh((n) => n + 1)} />} /> : null}
      {exportError ? <Notice text={exportError} /> : null}
      {!profit.report && profit.loading ? <SkeletonRows count={5} height={48} label="Loading profit" /> : null}
      {profit.report ? <ProfitStatement summary={profit.report.summary} desktop={profitColumns} /> : null}
      <View className="rounded-2xl border border-border-soft bg-surface-elevated px-3.5">
        <ValueRow label="Closing profit" value="Open" action="open" onPress={() => open('/central-kitchen/closing-profit', dates)} />
      </View>
      {profit.report?.rows.length ? (
        profitColumns ? (
          <View className="flex-row gap-4 rounded-t-xl bg-surface-tint px-4 py-2">
            <Text className="min-w-0 flex-1 text-xs font-bold text-text-secondary">Finished good</Text>
            {['Quantity', 'Sales', 'Cost', 'Profit'].map((label) => <Text key={label} className="w-28 text-right text-xs font-bold text-text-secondary">{label}</Text>)}
          </View>
        ) : <Text accessibilityRole="header" className="px-1 pt-1 text-sm font-extrabold text-text-primary">Profit by item</Text>
      ) : null}
    </View>
  );
  const pages = Math.ceil((profit.report?.total_rows ?? 0) / KITCHEN_REPORT_PAGE_SIZE);

  if (tab === 'profit') {
    return (
      <KScreen scroll={false} wide>
        <View className="w-full max-w-[1280px] flex-1 self-center" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
          <FlatList className={`w-full flex-1 self-center ${wide ? 'px-4' : 'max-w-[720px] px-3'}`} data={profit.report?.rows ?? []} keyExtractor={(r) => r.key}
            ListHeaderComponent={profitHeader} contentContainerStyle={{ paddingBottom: 32 }}
            renderItem={({ item: r }) => <View style={profit.loading ? { opacity: 0.45 } : undefined}><ProfitRow row={r} desktop={profitColumns} /></View>}
            ListFooterComponent={pages > 1 ? (
              <View className="mt-3 flex-row items-center justify-between gap-2">
                {profitPage > 0 ? <LinkButton label="Previous" onPress={() => setProfitPage((p) => p - 1)} /> : <View />}
                <Text className="text-xs text-text-secondary">Page {profitPage + 1} of {pages}</Text>
                {profitPage + 1 < pages ? <LinkButton label="Next" onPress={() => setProfitPage((p) => p + 1)} /> : <View />}
              </View>
            ) : null} />
        </View>
      </KScreen>
    );
  }

  return (
    <KScreen scroll={false} wide>
      <View className="w-full max-w-[1280px] flex-1 self-center" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {wide ? (
          <View className="flex-1 gap-3 px-4">
            {period}
            {tabs}
            <View className="flex-row items-center gap-3">
              <View className="w-[360px]">{kind}</View>
              <View className="min-w-0 flex-1">{search}</View>
            </View>
            {selects}
            {notices}
            <View className="min-h-0 flex-1 flex-row gap-4">
              <FlatList className="w-[360px] grow-0" data={[]} renderItem={() => null} ListHeaderComponent={split} contentContainerStyle={{ paddingBottom: 24 }} />
              <View className="min-w-0 flex-1">
                {result}
                <FlatList className="flex-1" data={listed} keyExtractor={(l) => l.key} renderItem={row} extraData={{ openId, loading, columns }}
                  ListEmptyComponent={empty} contentContainerStyle={{ paddingBottom: 24 }} keyboardShouldPersistTaps="handled" />
              </View>
            </View>
          </View>
        ) : (
          <FlatList className="w-full max-w-[720px] flex-1 self-center px-3" data={listed} keyExtractor={(l) => l.key} renderItem={row} extraData={{ openId, loading }}
            ListHeaderComponent={<View className="gap-2.5">{period}{tabs}{kind}{search}{selects}{notices}{result}{split}</View>}
            ListEmptyComponent={<View className="pt-2.5">{empty}</View>} contentContainerStyle={{ paddingBottom: 32 }} keyboardShouldPersistTaps="handled" />
        )}
      </View>
    </KScreen>
  );
}
