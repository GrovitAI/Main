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

/** The boxes that hold an amount, as shares. */
export const typedShares = (typed: Readonly<Record<string, string>>): Share[] =>
  Object.entries(typed)
    .map(([party_id, value]) => ({ party_id, amount: parseAmount(value) }))
    .filter((s) => s.amount > 0);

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
