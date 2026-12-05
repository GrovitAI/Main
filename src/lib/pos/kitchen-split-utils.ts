/**
 * Task 352: an expense split with branches. The kitchen pays the bill; each branch's share is money
 * it owes the kitchen, and what is not shared stays the kitchen's own cost. Pure.
 */
import { formatMoney, parseAmount } from '@/lib/pos/kitchen-utils';
import type { KitchenEntry } from '@/lib/pos/kitchen-types';

export type Share = { party_id: string; amount: number };

const paise = (amount: number): number => Math.round(amount * 100);

/** A share is an amount owed that belongs to an expense. */
export const isShare = (e: Pick<KitchenEntry, 'type' | 'share_of'>): boolean => e.type === 'carried' && !!e.share_of;

/** The live shares of one expense. */
export const sharesOf = <T extends Pick<KitchenEntry, 'type' | 'share_of' | 'voided_at'>>(entries: readonly T[], expenseId: string): T[] =>
  entries.filter((e) => e.share_of === expenseId && e.voided_at === null);

/**
 * Task 354: who shares, and which amounts were typed. A ticked branch without a typed amount takes
 * an equal part of what is left, so the shares follow the bill until someone changes one.
 */
export type SplitChoice = { ticked: readonly string[]; fixed: Readonly<Record<string, string>> };
export const NO_SPLIT: SplitChoice = { ticked: [], fixed: {} };

/** Each ticked branch's amount, to the paisa: odd paise go one each to the first ones. */
export function splitAmounts(bill: number, { ticked, fixed }: SplitChoice): Record<string, number> {
  const typed = (id: string): number | null => (fixed[id] === undefined ? null : paise(parseAmount(fixed[id] ?? '')));
  const free = ticked.filter((id) => typed(id) === null);
  const left = Math.max(0, paise(bill) - ticked.reduce((sum, id) => sum + (typed(id) ?? 0), 0));
  const each = free.length ? Math.floor(left / free.length) : 0;
  const odd = left - each * free.length;
  return Object.fromEntries(ticked.map((id) => {
    const at = free.indexOf(id);
    return [id, (at < 0 ? typed(id) ?? 0 : each + (at < odd ? 1 : 0)) / 100];
  }));
}

/** The shares to save: every ticked branch with something to pay. */
export function choiceShares(bill: number, choice: SplitChoice): Share[] {
  const amounts = splitAmounts(bill, choice);
  return choice.ticked.map((party_id) => ({ party_id, amount: amounts[party_id] ?? 0 })).filter((s) => s.amount > 0);
}

/** A saved split as a choice: still equal if that is what it was, else each amount as it stands. */
export function choiceFrom(bill: number, shares: readonly Share[]): SplitChoice {
  const ticked = shares.map((s) => s.party_id);
  const sorted = (amounts: number[]): string => amounts.map(paise).sort((a, b) => a - b).join();
  const equal = sorted(Object.values(splitAmounts(bill, { ticked, fixed: {} }))) === sorted(shares.map((s) => s.amount));
  return { ticked, fixed: equal ? {} : Object.fromEntries(shares.map((s) => [s.party_id, String(s.amount)])) };
}

export const shareTotal = (shares: readonly Pick<Share, 'amount'>[]): number =>
  shares.reduce((sum, s) => sum + paise(s.amount), 0) / 100;

/** What the kitchen keeps of a bill; below zero when the shares are more than the bill. */
export const kitchenKeeps = (bill: number, shares: readonly Pick<Share, 'amount'>[]): number =>
  (paise(bill) - paise(shareTotal(shares))) / 100;

/** "2 branches · ₹5,500", or null when nothing is shared. */
export function splitLabel(shares: readonly Share[]): string | null {
  if (shares.length === 0) return null;
  return `${shares.length} ${shares.length === 1 ? 'branch' : 'branches'} · ${formatMoney(shareTotal(shares))}`;
}
