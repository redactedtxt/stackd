// ---------------------------------------------------------------------------
// US equity market hours (NYSE / Nasdaq), computed locally in New York time.
//
// Day traders live by the clock: market orders only make sense while the
// regular session is open, and DAY orders expire at the close. Rather than
// call a "market clock" API, we convert the timestamp to America/New_York
// with Intl (which handles daylight-saving changes for us) and check it
// against the session schedule and a list of exchange holidays.
//
//   pre-market   4:00 – 9:30 ET
//   regular      9:30 – 16:00 ET   (13:00 on early-close days)
//   after-hours 16:00 – 20:00 ET   (17:00 on early-close days)
//
// Crypto never closes, so it doesn't use this module.
// ---------------------------------------------------------------------------

export type SessionPhase = 'pre' | 'regular' | 'post' | 'closed';

/** Full-day NYSE closures, YYYY-MM-DD (New York date). */
export const NYSE_HOLIDAYS = new Set([
  // 2026
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  // 2027
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

/** Days the regular session ends at 1:00 PM ET. */
export const NYSE_EARLY_CLOSES = new Set(['2026-11-27', '2026-12-24', '2027-11-26']);

const OPEN_MIN = 9 * 60 + 30;
const PRE_MIN = 4 * 60;

const nyFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface NyTime {
  /** New York calendar date, YYYY-MM-DD. Also the "trading day" key. */
  date: string;
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
  /** Minutes since New York midnight. */
  minutes: number;
}

export function nyTime(ts: number): NyTime {
  const parts: Record<string, string> = {};
  for (const p of nyFormatter.formatToParts(new Date(ts))) parts[p.type] = p.value;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: WEEKDAYS[parts.weekday],
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

export function isTradingDay(date: string, weekday: number): boolean {
  return weekday !== 0 && weekday !== 6 && !NYSE_HOLIDAYS.has(date);
}

/** Regular-session close for a trading day, in minutes since NY midnight. */
export function closeMinutes(date: string): number {
  return NYSE_EARLY_CLOSES.has(date) ? 13 * 60 : 16 * 60;
}

export function stockSession(ts: number): SessionPhase {
  const { date, weekday, minutes } = nyTime(ts);
  if (!isTradingDay(date, weekday)) return 'closed';
  const close = closeMinutes(date);
  if (minutes < PRE_MIN) return 'closed';
  if (minutes < OPEN_MIN) return 'pre';
  if (minutes < close) return 'regular';
  if (minutes < close + 4 * 60) return 'post';
  return 'closed';
}

/**
 * The trading day an order placed at `ts` belongs to: today if today's
 * regular session hasn't closed yet, otherwise the next trading day.
 * A DAY order placed at 7 PM is for tomorrow's session, like at a broker.
 */
export function sessionDateFor(ts: number): string {
  const now = nyTime(ts);
  if (isTradingDay(now.date, now.weekday) && now.minutes < closeMinutes(now.date)) return now.date;
  for (let i = 1; i <= 10; i++) {
    const t = nyTime(ts + i * 86_400_000);
    if (isTradingDay(t.date, t.weekday)) return t.date;
  }
  return now.date;
}

/** Has the regular session for `sessionDate` closed by `ts`? */
export function sessionEnded(sessionDate: string, ts: number): boolean {
  const now = nyTime(ts);
  if (now.date > sessionDate) return true;
  return now.date === sessionDate && now.minutes >= closeMinutes(sessionDate);
}

const PHASE_LABEL: Record<SessionPhase, string> = {
  pre: 'Pre-market',
  regular: 'Market open',
  post: 'After hours',
  closed: 'Market closed',
};

export function phaseLabel(phase: SessionPhase): string {
  return PHASE_LABEL[phase];
}

/**
 * The next regular-session open strictly after `ts`, as a short label like
 * "Thu 9:30 AM ET" (or "9:30 AM ET" if it's later today).
 */
export function nextOpenLabel(ts: number): string {
  const now = nyTime(ts);
  if (isTradingDay(now.date, now.weekday) && now.minutes < OPEN_MIN) return '9:30 AM ET';
  // Walk forward 24h at a time. DST changes happen on Sundays, so any
  // day this could double-count or skip is never a trading day anyway.
  for (let i = 1; i <= 10; i++) {
    const t = nyTime(ts + i * 86_400_000);
    if (isTradingDay(t.date, t.weekday)) {
      const day = Object.keys(WEEKDAYS).find((k) => WEEKDAYS[k] === t.weekday);
      return `${day} 9:30 AM ET`;
    }
  }
  return '9:30 AM ET';
}
