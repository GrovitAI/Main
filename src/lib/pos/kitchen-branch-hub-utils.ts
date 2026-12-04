/**
 * Task 345: what the Branches page shows about each branch, and its sends and receipts by day.
 * Pure, so it is unit-tested.
 */
import { matchesSearch } from '@/lib/pos/kitchen-utils';
import type { KitchenEntry, KitchenParty } from '@/lib/pos/kitchen-types';

/** The last day something happened with a branch, and what that day added up to. */
export type DayAmount = { date: string; amount: number };

export type BranchActivity = { lastSent: DayAmount | null; lastReceived: DayAmount | null };

export type BranchDay = { date: string; total: number; entries: KitchenEntry[] };

const cents = (n: number): number => Math.round(n * 100) / 100;

function later(now: DayAmount | null, entry: KitchenEntry): DayAmount {
  if (!now || entry.entry_date > now.date) return { date: entry.entry_date, amount: entry.amount };
  return entry.entry_date === now.date ? { date: now.date, amount: cents(now.amount + entry.amount) } : now;
}

/** Last send and last money received, for every branch that has one among these entries. */
export function branchActivity(entries: readonly KitchenEntry[]): Map<string, BranchActivity> {
  const result = new Map<string, BranchActivity>();
  for (const entry of entries) {
    if (entry.voided_at || !entry.party_id || (entry.type !== 'sent' && entry.type !== 'received')) continue;
    const now = result.get(entry.party_id) ?? { lastSent: null, lastReceived: null };
    result.set(entry.party_id, entry.type === 'sent'
      ? { ...now, lastSent: later(now.lastSent, entry) }
      : { ...now, lastReceived: later(now.lastReceived, entry) });
  }
  return result;
}

/** A branch row's second line: today's send first, then the last one, then any entry at all. */
export function branchNote(
  activity: BranchActivity | undefined,
  lastEntry: string | null,
  today: string,
  dayLabel: (day: string) => string,
  money: ((amount: number) => string) | null,
): string {
  const sent = activity?.lastSent ?? null;
  if (sent?.date === today) return money ? `Sent ${money(sent.amount)} today` : 'Sent today';
  if (sent) return `Last sent ${dayLabel(sent.date)}`;
  return lastEntry ? `Last entry ${dayLabel(lastEntry)}` : 'No entries yet';
}

/** Sends, or receipts, from branches: newest day first, each with its total. */
export function branchDays(
  entries: readonly KitchenEntry[],
  type: 'sent' | 'received',
  partiesById: ReadonlyMap<string, KitchenParty>,
  filter: { partyId: string | null; query: string; searchable: (entry: KitchenEntry) => readonly string[] },
): BranchDay[] {
  const chosen = entries.filter((entry) => {
    if (entry.type !== type || entry.voided_at || !entry.party_id) return false;
    if (partiesById.get(entry.party_id)?.kind !== 'branch') return false;
    if (filter.partyId && entry.party_id !== filter.partyId) return false;
    return !filter.query.trim() || matchesSearch(filter.query, ...filter.searchable(entry));
  });
  chosen.sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.created_at.localeCompare(a.created_at));
  const days: BranchDay[] = [];
  for (const entry of chosen) {
    const last = days[days.length - 1];
    if (last?.date === entry.entry_date) {
      last.entries.push(entry);
      last.total = cents(last.total + entry.amount);
    } else {
      days.push({ date: entry.entry_date, total: entry.amount, entries: [entry] });
    }
  }
  return days;
}
