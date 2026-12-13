/**
 * Reporting & Business Day Utilities
 *
 * Centralized, branch-configurable helper module for calculating:
 * 1. Effective reporting timestamps (settled_at for paid bills, created_at for unpaid/draft bills)
 * 2. Business day dates based on the branch operating window
 * 3. ISO timestamp bounds for date presets (today, yesterday, 7days, 30days, month, custom)
 *
 * Design (audit item H6, hours per branch since task 366)
 *   * A business day runs for exactly 24 hours, so EVERY transaction belongs to
 *     exactly one business day.
 *   * With a branch's opening and closing times set, the day changes over halfway
 *     through the closed hours: a late bill after closing stays on that day, and
 *     early prep before opening counts on the new one.
 *   * A branch with no hours set changes over at 02:30.
 *   * "Now" is always evaluated in the branch timezone (Asia/Kolkata), never in
 *     the device timezone, so a browser abroad reports the same day as the
 *     terminal in the restaurant.
 */

export interface BranchBusinessDayConfig {
  /** Minutes after midnight at which a business day starts. Negative means late the evening before. */
  day_start_minutes: number;
  timezone: string; // IANA zone, e.g. "Asia/Kolkata"
}

export const DEFAULT_BUSINESS_DAY_CONFIG: BranchBusinessDayConfig = {
  day_start_minutes: 150,
  timezone: 'Asia/Kolkata',
};

/** A branch's opening and closing times, "HH:MM" (seconds ignored). Closing at or before opening is the next day. */
export type BusinessHours = { opens_at: string; closes_at: string };

type BranchWithHours = { id: string; opens_at?: string | null; closes_at?: string | null };

export function businessHoursOf(branch: { opens_at?: string | null; closes_at?: string | null } | null | undefined): BusinessHours | null {
  return branch?.opens_at && branch.closes_at ? { opens_at: branch.opens_at.slice(0, 5), closes_at: branch.closes_at.slice(0, 5) } : null;
}

function minutesOf(value: string): number {
  const { h, m } = parseHm(value);
  return h * 60 + m;
}

/** Halfway through the closed hours, as minutes after the opening day's midnight. Matches public.business_day_start(). */
export function dayStartMinutes(hours: BusinessHours | null): number {
  if (!hours) return DEFAULT_BUSINESS_DAY_CONFIG.day_start_minutes;
  const opens = minutesOf(hours.opens_at);
  const closed = (opens - minutesOf(hours.closes_at) + 1440) % 1440;
  return opens - Math.floor(closed / 2);
}

// The hours of the branches this login can see; the signed-in branch's apply when none is named.
const branchHours = new Map<string, BusinessHours>();
let ownBranchId: string | null = null;

export function setBranchHours(branches: readonly BranchWithHours[], own: string | null): void {
  branchHours.clear();
  ownBranchId = own;
  for (const branch of branches) {
    const hours = businessHoursOf(branch);
    if (hours) branchHours.set(branch.id, hours);
  }
}

/** The business day of a branch; no branch (or "all branches") means the signed-in one. */
export function businessDayConfig(branchId?: string | null): BranchBusinessDayConfig {
  return { ...DEFAULT_BUSINESS_DAY_CONFIG, day_start_minutes: dayStartMinutes(branchHours.get(branchId ?? ownBranchId ?? '') ?? null) };
}

/** "01:30" as "1:30 AM". */
export function formatClock(value: string): string {
  const { h, m } = parseHm(value);
  return `${h % 12 === 0 ? 12 : h % 12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`;
}

export function closesNextDay(hours: BusinessHours): boolean {
  return minutesOf(hours.closes_at) <= minutesOf(hours.opens_at);
}

export function describeBusinessHours(hours: BusinessHours): string {
  return `${formatClock(hours.opens_at)} to ${formatClock(hours.closes_at)}${closesNextDay(hours) ? ' next day' : ''}`;
}

/** The time of day a new business day starts, as "05:45". */
export function dayStartClock(hours: BusinessHours | null): string {
  const minutes = (dayStartMinutes(hours) + 1440) % 1440;
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

/** For report headings: the branch's hours, or when its day changes over if none are set. */
export function describeBusinessDay(branchId?: string | null): string {
  const hours = branchHours.get(branchId ?? ownBranchId ?? '');
  return hours ? `business day ${describeBusinessHours(hours)}` : `new day at ${formatClock(dayStartClock(null))}`;
}

export type DatePreset = 'today' | 'yesterday' | '7days' | '30days' | 'month' | 'custom';

/**
 * Returns the effective reporting timestamp for a bill.
 * - Paid bills with valid settled_at -> use settled_at
 * - Unpaid / Draft / Cancelled bills -> use created_at
 */
export function getEffectiveReportingTimestamp(bill: {
  status?: string | null;
  settled_at?: string | null;
  created_at: string;
}): string {
  if (bill.status === 'paid' && bill.settled_at && bill.settled_at.trim().length > 0) {
    return bill.settled_at;
  }
  return bill.created_at;
}

// ─── Timezone helpers ────────────────────────────────────────────────────────

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number };

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = partsFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    partsFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/** Wall-clock parts of `date` in the given IANA timezone. */
export function getZonedParts(date: Date, timeZone: string): ZonedParts {
  try {
    const parts = getPartsFormatter(timeZone).formatToParts(date);
    const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0');
    const hour = get('hour');
    return { year: get('year'), month: get('month'), day: get('day'), hour: hour === 24 ? 0 : hour, minute: get('minute') };
  } catch {
    // Unknown timezone on this runtime: fall back to fixed IST (+05:30).
    const shifted = new Date(date.getTime() + 330 * 60_000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
    };
  }
}

/** Offset (minutes east of UTC) of `timeZone` at the given instant. */
function getZoneOffsetMinutes(date: Date, timeZone: string): number {
  const p = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
  const truncated = Math.floor(date.getTime() / 60_000) * 60_000;
  return Math.round((asUtc - truncated) / 60_000);
}

/**
 * Converts a wall-clock time in `timeZone` to an ISO UTC instant.
 * Handles DST-shifting zones by resolving the offset at the target instant.
 */
export function zonedTimeToUtcIso(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
  timeZone: string
): string {
  const naive = Date.UTC(year, month - 1, day, hours, minutes, 0, 0);
  const guess = new Date(naive - getZoneOffsetMinutes(new Date(naive), timeZone) * 60_000);
  const corrected = new Date(naive - getZoneOffsetMinutes(guess, timeZone) * 60_000);
  return corrected.toISOString();
}

function parseHm(value: string): { h: number; m: number } {
  const [h, m] = value.split(':').map(Number);
  return { h: Number.isFinite(h) ? h : 0, m: Number.isFinite(m) ? m : 0 };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** Adds `days` to a calendar date (no timezone involved). */
export function addCalendarDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  return formatYmd(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

// ─── Time of day (task 367) ──────────────────────────────────────────────────

/** A 24-hour time such as "9:00" or "23:30". */
export function isClockTime(value: string): boolean {
  return /^([01]?\d|2[0-3]):[0-5]\d$/.test(value);
}

/**
 * Whether an instant falls from `from` up to `to` by the clock in the branch timezone. A range such
 * as 18:00 to 02:00 runs past midnight; equal times mean all day. Matches public.in_time_window().
 */
export function inTimeWindow(timestamp: string, from: string, to: string, timeZone: string = DEFAULT_BUSINESS_DAY_CONFIG.timezone): boolean {
  const start = minutesOf(from);
  const end = minutesOf(to);
  if (start === end) return true;
  const p = getZonedParts(new Date(timestamp), timeZone);
  const at = p.hour * 60 + p.minute;
  return start < end ? at >= start && at < end : at >= start || at < end;
}

// ─── Business day resolution ─────────────────────────────────────────────────

/**
 * Normalizes an instant into its business day ("YYYY-MM-DD") for the branch.
 * Times before the day starts belong to the PREVIOUS calendar day.
 */
export function getBusinessDate(
  timestamp: string | Date,
  config: Partial<BranchBusinessDayConfig> = {}
): string {
  const cfg = { ...businessDayConfig(), ...config };
  const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '';

  const p = getZonedParts(d, cfg.timezone);
  const minutes = p.hour * 60 + p.minute;
  return addCalendarDays(formatYmd(p.year, p.month, p.day), Math.floor((minutes - cfg.day_start_minutes) / 1440));
}

/** The current business date in the branch timezone. */
export function getCurrentBusinessDate(
  config: Partial<BranchBusinessDayConfig> = {},
  now: Date = new Date()
): string {
  return getBusinessDate(now, config);
}

/**
 * UTC instants delimiting a business day: [its start on `ymd`, its start on `ymd + 1`).
 */
export function getBusinessDayWindow(
  ymd: string,
  config: Partial<BranchBusinessDayConfig> = {}
): { startTimestamp: string; endTimestamp: string } {
  const cfg = { ...businessDayConfig(), ...config };
  const [y, m, d] = ymd.split('-').map(Number);
  const [ny, nm, nd] = addCalendarDays(ymd, 1).split('-').map(Number);
  return {
    startTimestamp: zonedTimeToUtcIso(y, m, d, 0, cfg.day_start_minutes, cfg.timezone),
    endTimestamp: zonedTimeToUtcIso(ny, nm, nd, 0, cfg.day_start_minutes, cfg.timezone),
  };
}

function toCalendarDate(input: string | Date | undefined, fallback: string, timeZone: string): string {
  if (!input) return fallback;
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) return input;
  const parsed = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(parsed.getTime())) return fallback;
  const p = getZonedParts(parsed, timeZone);
  return formatYmd(p.year, p.month, p.day);
}

/**
 * Computes ISO startTimestamp / endTimestamp bounds for a preset, covering
 * whole business days (day start → next day start) in the branch timezone.
 */
export function getBusinessDayBounds(
  preset: DatePreset | string,
  fromDate?: string | Date,
  toDate?: string | Date,
  config: Partial<BranchBusinessDayConfig> = {},
  now: Date = new Date()
): { startTimestamp: string; endTimestamp: string } {
  const cfg = { ...businessDayConfig(), ...config };
  const today = getCurrentBusinessDate(cfg, now);

  let startDate = today;
  let endDate = today;

  switch (preset) {
    case 'today':
      break;
    case 'yesterday':
      startDate = addCalendarDays(today, -1);
      endDate = startDate;
      break;
    case '7days':
      startDate = addCalendarDays(today, -6);
      break;
    case '30days':
      startDate = addCalendarDays(today, -29);
      break;
    case 'month':
      startDate = `${today.slice(0, 8)}01`;
      break;
    default:
      if (preset === 'custom' || fromDate || toDate) {
        startDate = toCalendarDate(fromDate, today, cfg.timezone);
        endDate = toCalendarDate(toDate, today, cfg.timezone);
      }
  }

  if (startDate > endDate) {
    [startDate, endDate] = [endDate, startDate];
  }

  return {
    startTimestamp: getBusinessDayWindow(startDate, cfg).startTimestamp,
    endTimestamp: getBusinessDayWindow(endDate, cfg).endTimestamp,
  };
}
