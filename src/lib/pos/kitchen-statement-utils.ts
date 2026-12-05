/**
 * Task 343: one branch's or vendor's month as a statement to send: what stood at the start, each
 * bill and payment with the figure after it, and what stands at the end. Pure, so it is unit-tested.
 */
import { colors } from '@/lib/pos/brand';
import { formatMoney, formatQty, modeLabel, partyEffect, statementRows } from '@/lib/pos/kitchen-utils';
import { kitchenMonthLabel, kitchenMonthRange, kitchenRangeLabel } from '@/lib/pos/kitchen-analytics-utils';
import { historyDateLabel, historyTimeLabel } from '@/lib/pos/kitchen-history-utils';
import { escapeHtml } from '@/lib/pos/kitchen-invoice-utils';
import type { KitchenEntry, KitchenItem, KitchenParty, KitchenPartyKind } from '@/lib/pos/kitchen-types';

export type MonthStatementRow = { id: string; date: string; title: string; detail: string; billPaise: number; paidPaise: number; balancePaise: number };

export type MonthStatement = {
  month: string;
  from: string;
  to: string;
  openingPaise: number;
  rows: MonthStatementRow[];
  billedPaise: number;
  paidPaise: number;
  closingPaise: number;
  bills: number;
  payments: number;
};

const paise = (rupees: number): number => Math.round(rupees * 100);

/** What the line was, in words the other side knows. Staff notes stay inside the app. */
function describe(e: KitchenEntry, kind: KitchenPartyKind, itemsById: ReadonlyMap<string, KitchenItem>): { title: string; detail: string } {
  const items = e.lines
    .map((l) => {
      const item = itemsById.get(l.item_id);
      return `${item?.name ?? 'Removed item'} ${formatQty(l.qty, item?.unit ?? '').trim()}`;
    })
    .join(', ');
  switch (e.type) {
    case 'sent': return { title: 'Delivery', detail: items };
    case 'bought': return { title: e.paid ? 'Purchase, paid at once' : 'Purchase', detail: [items, e.paid ? modeLabel(e.mode) : ''].filter(Boolean).join(' · ') };
    case 'received':
    case 'paid': return { title: kind === 'branch' ? 'Payment received' : 'Payment', detail: modeLabel(e.mode) };
    // An expense by particular keeps its name in the note (task 279).
    case 'spent': return { title: (e.particular_id ? e.note : null) ?? e.category ?? 'Expense', detail: e.qty !== null && e.qty_unit ? formatQty(e.qty, e.qty_unit) : '' };
    // Task 352: a share says which expense it is part of; the app wrote that note itself.
    case 'carried': return { title: e.share_of ? e.note ?? 'Share of an expense' : 'Pending from earlier', detail: '' };
    default: return { title: 'Entry', detail: items };
  }
}

/** The first month there is anything to state; the current month when there is nothing yet. */
export function firstStatementMonth(entries: readonly KitchenEntry[], party: Pick<KitchenParty, 'id' | 'kind' | 'opening'>, today: string): string {
  const rows = statementRows(entries, party.id, party.kind, party.opening);
  const first = rows[rows.length - 1]?.entry.entry_date;
  const current = today.slice(0, 7);
  return first && first.slice(0, 7) < current ? first.slice(0, 7) : current;
}

/** The same lines and running figure as the name's page, cut to one calendar month. */
export function monthStatement(
  entries: readonly KitchenEntry[],
  party: Pick<KitchenParty, 'id' | 'kind' | 'opening'>,
  itemsById: ReadonlyMap<string, KitchenItem>,
  month: string,
  today: string,
): MonthStatement {
  const range = kitchenMonthRange(month, today);
  let openingPaise = paise(party.opening);
  const rows: MonthStatementRow[] = [];
  let billedPaise = 0;
  let paidPaise = 0;
  let bills = 0;
  let payments = 0;
  // Oldest first.
  for (const { entry, balanceAfter } of statementRows(entries, party.id, party.kind, party.opening).reverse()) {
    if (entry.entry_date < range.startDate) { openingPaise = paise(balanceAfter); continue; }
    if (entry.entry_date.slice(0, 7) !== month) continue;
    const effect = paise(partyEffect(entry, party.kind));
    // A purchase paid on the spot is a bill and its payment at once: both show, and nothing stays owed.
    const atOnce = effect === 0 && entry.type === 'bought' && party.kind === 'vendor' ? paise(entry.amount) : 0;
    if (effect === 0 && atOnce === 0) continue;
    const bill = atOnce || Math.max(effect, 0);
    const paid = atOnce || Math.max(-effect, 0);
    billedPaise += bill;
    paidPaise += paid;
    if (bill > 0) bills += 1;
    if (paid > 0) payments += 1;
    rows.push({ id: entry.id, date: entry.entry_date, ...describe(entry, party.kind, itemsById), billPaise: bill, paidPaise: paid, balancePaise: paise(balanceAfter) });
  }
  return {
    month, from: range.startDate, to: range.endDate, openingPaise, rows, billedPaise, paidPaise,
    closingPaise: openingPaise + billedPaise - paidPaise, bills, payments,
  };
}

/** Nothing happened and nothing is owed either way. */
export const isEmptyStatement = (s: MonthStatement): boolean => s.rows.length === 0 && s.openingPaise === 0;

/** A balance in words: money paid ahead is never shown as a minus figure. */
export const statementBalance = (value: number): string => value < 0 ? `${formatMoney(-value / 100)} advance` : formatMoney(value / 100);

export const statementClosingLabel = (value: number): string => value < 0 ? 'Paid in advance' : 'Balance due';

export type StatementDocument = {
  statement: MonthStatement;
  kitchenName: string;
  partyName: string;
  kind: KitchenPartyKind;
  madeAt: Date;
};

type DocumentHead = { title: string; kitchenName: string; label: string; month: string; from: string; to: string; partyName: string; madeAt: Date };

/** The page both documents share. An exported document, never app UI: no remote assets or scripts; `logo` is a data URI. */
function documentHtml({ title, kitchenName, label, month, from, to, partyName, madeAt }: DocumentHead, body: string, logo: string): string {
  const e = escapeHtml;
  const name = kitchenMonthLabel(month);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(`${partyName} ${title} ${name}`)}</title><style>
    @page{size:A4;margin:14mm}body{font-family:Arial,sans-serif;color:${colors.textPrimary};font-size:12px;line-height:1.45;margin:0;padding:24px;background:${colors.surfaceElevated};-webkit-print-color-adjust:exact;print-color-adjust:exact}
    h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:0}p{margin:3px 0}header{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid ${colors.primary};padding-bottom:14px}
    .brand{display:flex;align-items:center;gap:14px}.logo{width:100px;height:auto;display:block}.right{text-align:right}section{margin:16px 0}
    table{width:100%;border-collapse:collapse}thead{display:table-header-group}th{text-align:left;font-size:11px;color:${colors.textSecondary};background:${colors.surfaceTint}}
    td,th{padding:7px 8px;border-bottom:1px solid ${colors.borderSoft};vertical-align:top;overflow-wrap:anywhere}tr{break-inside:avoid}.date{white-space:nowrap}
    .number{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}.detail{color:${colors.textSecondary};font-size:11px}.carry td{background:${colors.surfaceTint};font-weight:bold}
    .totals{margin-left:auto;width:280px;break-inside:avoid}.totals p{display:flex;justify-content:space-between;gap:16px}.closing{border-top:2px solid ${colors.primary};padding-top:8px;font-size:15px;font-weight:bold}
    footer{border-top:1px solid ${colors.borderSoft};padding-top:10px;color:${colors.textSecondary};font-size:11px}@media print{body{padding:0}}
    </style></head><body><header><div class="brand">${logo ? `<img class="logo" src="${logo}" alt="Le Laban">` : ''}<div><h2>${e(kitchenName)}</h2><p>${e(label)}</p></div></div><div class="right"><h1>${e(name)}</h1><p>${e(kitchenRangeLabel({ startDate: from, endDate: to }))}</p></div></header>
    <section><strong>${e(partyName)}</strong></section>
    ${body}
    <footer><p>As recorded up to ${e(historyTimeLabel(madeAt.toISOString()))}.</p></footer></body></html>`;
}

export function statementHtml({ statement: s, kitchenName, partyName, kind, madeAt }: StatementDocument, logo = ''): string {
  const e = escapeHtml;
  const money = (value: number): string => e(formatMoney(value / 100));
  const rows = s.rows.map((r) => `<tr><td class="date">${e(historyDateLabel(r.date))}</td><td><strong>${e(r.title)}</strong>${r.detail ? `<div class="detail">${e(r.detail)}</div>` : ''}</td><td class="number">${r.billPaise ? money(r.billPaise) : ''}</td><td class="number">${r.paidPaise ? money(r.paidPaise) : ''}</td><td class="number">${e(statementBalance(r.balancePaise))}</td></tr>`).join('');
  const closing = s.closingPaise < 0 ? -s.closingPaise : s.closingPaise;
  const body = `<table><thead><tr><th>Date</th><th>Details</th><th class="number">Bill</th><th class="number">Payment</th><th class="number">Balance</th></tr></thead><tbody>
    <tr class="carry"><td class="date">${e(historyDateLabel(s.from))}</td><td>Opening balance</td><td></td><td></td><td class="number">${e(statementBalance(s.openingPaise))}</td></tr>${rows || '<tr><td></td><td>No bills or payments this month</td><td></td><td></td><td></td></tr>'}</tbody></table>
    <section class="totals"><p><span>Opening balance</span><span>${e(statementBalance(s.openingPaise))}</span></p><p><span>Bills (${s.bills})</span><span>${money(s.billedPaise)}</span></p><p><span>Payments (${s.payments})</span><span>${money(s.paidPaise)}</span></p><p class="closing"><span>${e(statementClosingLabel(s.closingPaise))}</span><span>${money(closing)}</span></p></section>`;
  return documentHtml({ title: 'statement', kitchenName, label: `${kind === 'branch' ? 'Branch' : 'Vendor'} statement`, month: s.month, from: s.from, to: s.to, partyName, madeAt }, body, logo);
}

// ─── Item-wise (task 344) ────────────────────────────────────────────────────

export type ItemSummaryRow = { key: string; name: string; unit: string; qty: number; pricePaise: number; totalPaise: number };

export type ItemSummary = {
  month: string;
  from: string;
  to: string;
  rows: ItemSummaryRow[];
  totalPaise: number;
  items: number;
  deliveries: number;
};

/**
 * What one branch was sent in a month, each item once with its total quantity. An item whose sale
 * price changed in the month has one row per price, so every total is quantity × price.
 */
export function monthItemSummary(
  entries: readonly KitchenEntry[],
  partyId: string,
  itemsById: ReadonlyMap<string, KitchenItem>,
  month: string,
  today: string,
): ItemSummary {
  const range = kitchenMonthRange(month, today);
  const rows = new Map<string, ItemSummaryRow>();
  const itemIds = new Set<string>();
  let deliveries = 0;
  let totalPaise = 0;
  for (const entry of entries) {
    if (entry.type !== 'sent' || entry.party_id !== partyId || entry.voided_at || entry.entry_date.slice(0, 7) !== month) continue;
    deliveries += 1;
    for (const line of entry.lines) {
      const pricePaise = paise(line.price);
      const key = `${line.item_id}:${pricePaise}`;
      const item = itemsById.get(line.item_id);
      const row = rows.get(key) ?? { key, name: item?.name ?? 'Removed item', unit: item?.unit ?? '', qty: 0, pricePaise, totalPaise: 0 };
      row.qty = Math.round((row.qty + line.qty) * 1000) / 1000;
      row.totalPaise += paise(line.line_total);
      rows.set(key, row);
      itemIds.add(line.item_id);
      totalPaise += paise(line.line_total);
    }
  }
  return {
    month, from: range.startDate, to: range.endDate, totalPaise, items: itemIds.size, deliveries,
    rows: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.pricePaise - b.pricePaise),
  };
}

export type ItemSummaryDocument = { summary: ItemSummary; kitchenName: string; partyName: string; madeAt: Date };

export function itemSummaryHtml({ summary: s, kitchenName, partyName, madeAt }: ItemSummaryDocument, logo = ''): string {
  const e = escapeHtml;
  const money = (value: number): string => e(formatMoney(value / 100));
  const rows = s.rows.map((r) => `<tr><td>${e(r.name)}</td><td class="number">${e(formatQty(r.qty, r.unit).trim())}</td><td class="number">${money(r.pricePaise)}${r.unit ? ` / ${e(r.unit === 'pcs' ? 'pc' : r.unit)}` : ''}</td><td class="number">${money(r.totalPaise)}</td></tr>`).join('');
  const body = `<table><thead><tr><th>Item</th><th class="number">Total quantity</th><th class="number">Sale price</th><th class="number">Total</th></tr></thead><tbody>${rows || '<tr><td>Nothing sent this month</td><td></td><td></td><td></td></tr>'}</tbody></table>
    <section class="totals"><p><span>Items</span><span>${s.items}</span></p><p><span>Deliveries</span><span>${s.deliveries}</span></p><p class="closing"><span>Total</span><span>${money(s.totalPaise)}</span></p></section>`;
  return documentHtml({ title: 'items sent', kitchenName, label: 'Items sent', month: s.month, from: s.from, to: s.to, partyName, madeAt }, body, logo);
}
