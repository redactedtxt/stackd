// ---------------------------------------------------------------------------
// Candlestick (OHLC) helpers. Pure functions, unit tested.
//
// The feed keeps ONE series per symbol: 1-minute candles. Every incoming
// trade either extends the current minute's candle or opens a new one.
// Bigger timeframes (5m, 15m) are derived on demand by `aggregate`, so
// there's a single source of truth and no risk of timeframes disagreeing.
// ---------------------------------------------------------------------------

export interface Candle {
  /** Bucket start, ms. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export const MINUTE_MS = 60_000;
/** About three trading days of 1-minute candles, including extended hours. */
export const MAX_CANDLES = 3000;

export function bucketStart(ts: number, minutes = 1): number {
  const size = minutes * MINUTE_MS;
  return Math.floor(ts / size) * size;
}

/**
 * Fold one trade into a 1-minute candle series (oldest → newest).
 * Returns a new array; the input is never mutated. Trades older than the
 * newest candle's minute update that candle if it exists, otherwise they're
 * dropped (out-of-order prints are rare and too late to chart).
 */
export function applyTrade(candles: Candle[], price: number, size: number, ts: number): Candle[] {
  const t = bucketStart(ts);
  const last = candles[candles.length - 1];
  if (!last || t > last.t) {
    const next = [...candles, { t, o: price, h: price, l: price, c: price, v: size }];
    return next.length > MAX_CANDLES ? next.slice(-MAX_CANDLES) : next;
  }
  const idx = t === last.t ? candles.length - 1 : candles.findIndex((c) => c.t === t);
  if (idx === -1) return candles;
  const cur = candles[idx];
  const isLatest = idx === candles.length - 1;
  const updated: Candle = {
    ...cur,
    h: Math.max(cur.h, price),
    l: Math.min(cur.l, price),
    // Only the newest candle's close moves; a late print can't rewrite an
    // older candle's close.
    c: isLatest ? price : cur.c,
    v: cur.v + size,
  };
  const next = candles.slice();
  next[idx] = updated;
  return next;
}

/**
 * Replace (or insert) a whole candle — used when the exchange sends its
 * official minute bar, which wins over our trade-by-trade reconstruction.
 */
export function upsertCandle(candles: Candle[], bar: Candle): Candle[] {
  const last = candles[candles.length - 1];
  if (!last || bar.t > last.t) return [...candles, bar].slice(-MAX_CANDLES);
  const idx = candles.findIndex((c) => c.t === bar.t);
  if (idx === -1) {
    // Older bar we never saw: insert in order.
    const next = [...candles, bar].sort((a, b) => a.t - b.t);
    return next.slice(-MAX_CANDLES);
  }
  const next = candles.slice();
  next[idx] = bar;
  return next;
}

/** Roll 1-minute candles up into N-minute candles. */
export function aggregate(candles: Candle[], minutes: number): Candle[] {
  if (minutes <= 1) return candles;
  const out: Candle[] = [];
  for (const c of candles) {
    const t = bucketStart(c.t, minutes);
    const cur = out[out.length - 1];
    if (cur && cur.t === t) {
      cur.h = Math.max(cur.h, c.h);
      cur.l = Math.min(cur.l, c.l);
      cur.c = c.c;
      cur.v += c.v;
    } else {
      out.push({ ...c, t });
    }
  }
  return out;
}

/**
 * Turn a price path sampled once a minute into candles — used to seed the
 * chart for simulated symbols from the simulator's intraday history.
 * Each candle opens at the previous minute's price and closes at this one.
 */
export function candlesFromPath(points: { t: number; p: number }[], volume: (i: number) => number): Candle[] {
  const out: Candle[] = [];
  for (let i = 1; i < points.length; i++) {
    const o = points[i - 1].p;
    const c = points[i].p;
    const wick = Math.abs(c - o) * 0.6;
    out.push({
      t: bucketStart(points[i].t),
      o,
      c,
      h: Math.max(o, c) + wick * ((i * 7) % 5) / 5,
      l: Math.min(o, c) - wick * ((i * 3) % 5) / 5,
      v: volume(i),
    });
  }
  return out;
}
