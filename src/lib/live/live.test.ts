import { describe, expect, it } from 'vitest';
import { aggregate, applyTrade, bucketStart, upsertCandle, MINUTE_MS, type Candle } from './candles';
import { nextOpenLabel, nyTime, sessionDateFor, sessionEnded, stockSession } from './marketHours';
import { parseSnapshot, parseStreamFrame } from './alpaca';
import { tradableBook } from './quotes';
import { scorecard } from './stats';
import { normalizeTicker, sourceFor } from './symbols';
import type { Execution } from './orderEngine';

// Helpers: an instant given as New York wall-clock time. Dec 2026 is EST
// (UTC−5); Jul 2026 is EDT (UTC−4).
const est = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00-05:00`);
const edt = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00-04:00`);

describe('market hours', () => {
  it('converts to New York time across daylight saving', () => {
    expect(nyTime(est('2026-12-02', '09:30'))).toEqual({ date: '2026-12-02', weekday: 3, minutes: 570 });
    expect(nyTime(edt('2026-07-15', '09:30')).minutes).toBe(570);
  });

  it('knows the session phases on a normal day', () => {
    expect(stockSession(est('2026-12-02', '03:59'))).toBe('closed');
    expect(stockSession(est('2026-12-02', '04:00'))).toBe('pre');
    expect(stockSession(est('2026-12-02', '09:29'))).toBe('pre');
    expect(stockSession(est('2026-12-02', '09:30'))).toBe('regular');
    expect(stockSession(est('2026-12-02', '15:59'))).toBe('regular');
    expect(stockSession(est('2026-12-02', '16:00'))).toBe('post');
    expect(stockSession(est('2026-12-02', '20:00'))).toBe('closed');
  });

  it('is closed on weekends and holidays, and closes early on half days', () => {
    expect(stockSession(est('2026-12-05', '11:00'))).toBe('closed'); // Saturday
    expect(stockSession(est('2026-12-25', '11:00'))).toBe('closed'); // Christmas
    expect(stockSession(est('2026-12-24', '12:59'))).toBe('regular');
    expect(stockSession(est('2026-12-24', '13:00'))).toBe('post');
  });

  it('assigns DAY orders to the right session and expires them at the close', () => {
    expect(sessionDateFor(est('2026-12-02', '08:00'))).toBe('2026-12-02');
    expect(sessionDateFor(est('2026-12-02', '17:00'))).toBe('2026-12-03');
    expect(sessionDateFor(est('2026-12-04', '17:00'))).toBe('2026-12-07'); // Fri evening → Mon
    expect(sessionEnded('2026-12-02', est('2026-12-02', '15:59'))).toBe(false);
    expect(sessionEnded('2026-12-02', est('2026-12-02', '16:00'))).toBe(true);
    expect(sessionEnded('2026-12-02', est('2026-12-03', '09:00'))).toBe(true);
  });

  it('labels the next open', () => {
    expect(nextOpenLabel(est('2026-12-02', '08:00'))).toBe('9:30 AM ET');
    expect(nextOpenLabel(est('2026-12-04', '17:00'))).toBe('Mon 9:30 AM ET');
    expect(nextOpenLabel(est('2026-12-24', '14:00'))).toBe('Mon 9:30 AM ET'); // skips Christmas + weekend
  });
});

describe('candles', () => {
  const t0 = 1_800_000_000_000 - (1_800_000_000_000 % MINUTE_MS);

  it('builds 1-minute OHLCV candles from trades', () => {
    let c: Candle[] = [];
    c = applyTrade(c, 10, 100, t0 + 1_000);
    c = applyTrade(c, 12, 50, t0 + 20_000);
    c = applyTrade(c, 9, 25, t0 + 40_000);
    c = applyTrade(c, 11, 10, t0 + 59_999);
    c = applyTrade(c, 11.5, 5, t0 + MINUTE_MS);
    expect(c).toEqual([
      { t: t0, o: 10, h: 12, l: 9, c: 11, v: 185 },
      { t: t0 + MINUTE_MS, o: 11.5, h: 11.5, l: 11.5, c: 11.5, v: 5 },
    ]);
  });

  it('lets a late trade widen an old candle but not change its close', () => {
    let c = applyTrade([], 10, 1, t0);
    c = applyTrade(c, 11, 1, t0 + MINUTE_MS);
    c = applyTrade(c, 8, 1, t0 + 30_000);
    expect(c[0]).toMatchObject({ l: 8, c: 10, v: 2 });
  });

  it('prefers the exchange’s official bar over our reconstruction', () => {
    const c = applyTrade([], 10, 1, t0);
    const official = { t: t0, o: 10, h: 10.5, l: 9.9, c: 10.2, v: 900 };
    expect(upsertCandle(c, official)).toEqual([official]);
  });

  it('aggregates to bigger timeframes', () => {
    const five = bucketStart(t0, 5);
    const ones = [0, 1, 2, 3, 4, 5].map((i) => ({ t: five + i * MINUTE_MS, o: i, h: i + 1, l: i - 1, c: i + 0.5, v: 10 }));
    expect(aggregate(ones, 5)).toEqual([
      { t: five, o: 0, h: 5, l: -1, c: 4.5, v: 50 },
      { t: five + 5 * MINUTE_MS, o: 5, h: 6, l: 4, c: 5.5, v: 10 },
    ]);
  });
});

describe('Alpaca parsing', () => {
  it('parses stream frames', () => {
    const frame = JSON.stringify([
      { T: 'success', msg: 'connected' },
      { T: 't', S: 'AAPL', p: 189.5, s: 100, t: '2026-12-02T15:00:00.123Z' },
      { T: 'q', S: 'BTC/USD', bp: 59_000, bs: 0.5, ap: 59_010, as: 0.2, t: '2026-12-02T15:00:01Z' },
      { T: 'b', S: 'AAPL', o: 1, h: 2, l: 0.5, c: 1.5, v: 1000, t: '2026-12-02T15:00:00Z' },
      { T: 'error', code: 406, msg: 'connection limit exceeded' },
    ]);
    expect(parseStreamFrame(frame)).toEqual([
      { kind: 'connected' },
      { kind: 'trade', symbol: 'AAPL', price: 189.5, size: 100, ts: Date.parse('2026-12-02T15:00:00.123Z') },
      { kind: 'quote', symbol: 'BTC', bid: 59_000, ask: 59_010, bidSize: 0.5, askSize: 0.2, ts: Date.parse('2026-12-02T15:00:01Z') },
      { kind: 'bar', symbol: 'AAPL', candle: { t: Date.parse('2026-12-02T15:00:00Z'), o: 1, h: 2, l: 0.5, c: 1.5, v: 1000 } },
      { kind: 'error', code: 406, message: 'connection limit exceeded' },
    ]);
    expect(parseStreamFrame('not json')).toEqual([]);
  });

  it('parses snapshots, using the midpoint for crypto when the last trade is stale', () => {
    const snap = {
      latestTrade: { p: 100, t: '2026-12-02T15:00:00Z' },
      latestQuote: { bp: 101, ap: 103, bs: 1, as: 2, t: '2026-12-02T15:05:00Z' },
      dailyBar: { o: 98, h: 104, l: 97, c: 100, v: 5000 },
      prevDailyBar: { c: 95 },
    };
    expect(parseSnapshot(snap)).toMatchObject({ last: 100, prevClose: 95, high: 104, volume: 5000 });
    expect(parseSnapshot(snap, true)).toMatchObject({ last: 102, ts: Date.parse('2026-12-02T15:05:00Z') });
    expect(parseSnapshot({})).toBeNull();
  });
});

describe('quotes and symbols', () => {
  it('falls back to an estimated spread when the quote is missing, crossed or too wide', () => {
    expect(tradableBook({ bid: 99.9, ask: 100.1, last: 100 })).toEqual({ bid: 99.9, ask: 100.1, last: 100, estimated: false });
    for (const q of [
      { bid: 0, ask: 0, last: 100 },
      { bid: 101, ask: 100, last: 100 },
      { bid: 90, ask: 110, last: 100 },
    ]) {
      const b = tradableBook(q);
      expect(b.estimated).toBe(true);
      expect(b.bid).toBeCloseTo(99.95);
      expect(b.ask).toBeCloseTo(100.05);
    }
  });

  it('routes each symbol to real or simulated data', () => {
    expect(sourceFor('BTC', false)).toBe('alpaca'); // crypto is free
    expect(sourceFor('AAPL', false)).toBe('sim');
    expect(sourceFor('AAPL', true)).toBe('alpaca');
    expect(sourceFor('XEQT', true)).toBe('sim'); // TSX-listed
    expect(sourceFor('GME', false)).toBeNull();
    expect(sourceFor('GME', true)).toBe('alpaca');
  });

  it('normalises tickers', () => {
    expect(normalizeTicker(' brk.b ')).toBe('BRK.B');
    expect(normalizeTicker('not a ticker')).toBeNull();
  });
});

describe('scorecard', () => {
  const ex = (side: 'buy' | 'sell', realizedPnl: number, ts: number, commission = 0): Execution => ({
    id: String(ts),
    orderId: 'o',
    symbol: 'AAPL',
    side,
    qty: 1,
    price: 100,
    commission,
    realizedPnl,
    ts,
  });

  it('computes win rate, payoff and profit factor from closed trades', () => {
    const day1 = est('2026-12-01', '10:00');
    const day2 = est('2026-12-02', '10:00');
    const s = scorecard([
      ex('buy', 0, day1, 1),
      ex('sell', 30, day1 + 1),
      ex('sell', 30, day1 + 2),
      ex('sell', -20, day1 + 3),
      ex('sell', -60, day2),
    ]);
    expect(s.closedTrades).toBe(4);
    expect(s.winRate).toBe(0.5);
    expect(s.avgWin).toBe(30);
    expect(s.avgLoss).toBe(40);
    expect(s.profitFactor).toBeCloseTo(60 / 80);
    expect(s.expectancy).toBe(-5);
    expect(s.net).toBe(-20);
    expect(s.commissions).toBe(1);
    expect(s.days.map((d) => [d.day, d.net])).toEqual([
      ['2026-12-01', 40],
      ['2026-12-02', -60],
    ]);
    expect([s.greenDays, s.redDays]).toEqual([1, 1]);
  });

  it('handles no trades and no losers', () => {
    expect(scorecard([]).profitFactor).toBe(0);
    expect(scorecard([ex('sell', 5, est('2026-12-01', '10:00'))]).profitFactor).toBe(Infinity);
  });
});
