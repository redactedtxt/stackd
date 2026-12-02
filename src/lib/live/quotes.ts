import type { Book } from './orderEngine';
import type { QuoteSource } from './symbols';

// ---------------------------------------------------------------------------
// The quote shape the trade screen works with, whatever the source.
// ---------------------------------------------------------------------------

export interface LiveQuote {
  symbol: string;
  source: QuoteSource;
  last: number;
  bid: number;
  ask: number;
  bidSize: number;
  askSize: number;
  prevClose: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  /** Time of the last update, ms. */
  ts: number;
}

/** Wider than this (as a fraction of price) and we don't trust the quote. */
export const MAX_TRUSTED_SPREAD = 0.02;
/** Half-spread used when the real quote is missing or untrustworthy. */
export const FALLBACK_HALF_SPREAD = 0.0005;

/**
 * The book orders actually fill against. IEX-only quotes are sometimes
 * missing (0), crossed (ask < bid) or absurdly wide on quiet names; filling
 * a market order at a stale $5-wide ask would teach the wrong lesson. In
 * those cases we fall back to the last trade ± 0.05% and flag it, so the
 * UI can mark the spread as estimated.
 */
export function tradableBook(q: Pick<LiveQuote, 'bid' | 'ask' | 'last'>): Book & { estimated: boolean } {
  const { bid, ask, last } = q;
  const sane = bid > 0 && ask > 0 && ask >= bid && (ask - bid) / last <= MAX_TRUSTED_SPREAD;
  if (sane) return { bid, ask, last, estimated: false };
  return {
    bid: last * (1 - FALLBACK_HALF_SPREAD),
    ask: last * (1 + FALLBACK_HALF_SPREAD),
    last,
    estimated: true,
  };
}

export function dayChange(q: LiveQuote): { abs: number; pct: number } {
  const abs = q.last - q.prevClose;
  return { abs, pct: q.prevClose > 0 ? (abs / q.prevClose) * 100 : 0 };
}
