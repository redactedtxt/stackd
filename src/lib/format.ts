// ---------------------------------------------------------------------------
// Formatting helpers. Centralized so money/percent formatting is identical
// everywhere in the app.
// ---------------------------------------------------------------------------

const money = new Intl.NumberFormat('en-CA', {
  style: 'currency',
  currency: 'CAD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const moneyPrecise = new Intl.NumberFormat('en-CA', {
  style: 'currency',
  currency: 'CAD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

/** $1,234.56 — standard money. */
export function fmtMoney(n: number): string {
  return money.format(n);
}

/**
 * Money that adapts to tiny prices (DOGE at $0.32 needs more decimals than
 * a $500 stock).
 */
export function fmtPrice(n: number): string {
  return n < 1 ? moneyPrecise.format(n) : money.format(n);
}

/** +$12.34 / −$12.34 with an explicit sign. */
export function fmtSignedMoney(n: number): string {
  const sign = n >= 0 ? '+' : '−';
  return sign + money.format(Math.abs(n));
}

/** +1.23% / −1.23% */
export function fmtPct(n: number): string {
  const sign = n >= 0 ? '+' : '−';
  return `${sign}${Math.abs(n).toFixed(2)}%`;
}

/** Share quantities: whole numbers plain, fractional up to 6 dp. */
export function fmtQty(n: number): string {
  if (Number.isInteger(n)) return n.toLocaleString();
  return n.toLocaleString('en-CA', { maximumFractionDigits: 6 });
}

/** 12.4K / 3.1M compact numbers. */
export function fmtCompact(n: number): string {
  return new Intl.NumberFormat('en-CA', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(n);
}

/** "Mar 4" / "Mar 4, 2025" style dates. */
export function fmtDate(ts: number, withYear = false): string {
  return new Date(ts).toLocaleDateString('en-CA', {
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
  });
}

/** "2:34 PM" */
export function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-CA', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Relative label for activity feeds: "just now", "3h ago", "Mar 4". */
export function fmtRelative(ts: number): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return fmtDate(ts, days > 300);
}

// --- USD: the day-trading screen trades US-listed assets in US dollars. ---

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usdPrecise = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 4,
  maximumFractionDigits: 6,
});

/** US$1,234.56 shown as $1,234.56 (the trade screen is USD-only). */
export function fmtUsd(n: number): string {
  return usd.format(n);
}

/** Quote prices: 2 decimals, or 4–6 for sub-dollar coins like DOGE. */
export function fmtUsdPrice(n: number): string {
  return Math.abs(n) < 1 && n !== 0 ? usdPrecise.format(n) : usd.format(n);
}

/** +$12.34 / −$12.34 */
export function fmtSignedUsd(n: number): string {
  return (n >= 0 ? '+' : '−') + usd.format(Math.abs(n));
}

/**
 * Bare price for dense tables: 189.42 / 0.059105. Pass `ref` (the asset's
 * price) to format a difference, like a spread or change, at the price's
 * precision: a $0.04 spread on a $68 stock is "0.04", not "0.041086".
 */
export function fmtNum(n: number, ref?: number): string {
  if (!Number.isFinite(n) || (n === 0 && ref === undefined)) return '—';
  const abs = Math.abs(ref ?? n);
  const digits = abs < 1 ? 6 : abs < 10 ? 4 : 2;
  return n.toLocaleString('en-US', { minimumFractionDigits: Math.min(digits, 2), maximumFractionDigits: digits });
}
