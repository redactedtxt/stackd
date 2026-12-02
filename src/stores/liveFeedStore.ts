import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  AlpacaStream,
  CRYPTO_STREAM_URL,
  STOCK_STREAM_URL,
  fetchMinuteBars,
  fetchSnapshots,
  verifyKeys,
  type AlpacaKeys,
  type Snapshot,
  type StreamMessage,
  type StreamStatus,
} from '../lib/live/alpaca';
import { applyTrade, candlesFromPath, upsertCandle, type Candle } from '../lib/live/candles';
import { stockSession } from '../lib/live/marketHours';
import { tradableBook, type LiveQuote } from '../lib/live/quotes';
import { isCrypto, normalizeTicker, sourceFor } from '../lib/live/symbols';
import { getAsset } from '../data/assets';
import { getIntradayHistory } from '../lib/market';
import { useMarketStore } from './marketStore';
import { useDayTradeStore } from './dayTradeStore';

// ---------------------------------------------------------------------------
// The live market-data feed behind the Trade screen.
//
// Three data paths feed ONE quote/candle model:
//   1. Alpaca WebSocket   — stocks (and crypto) when the user has API keys.
//                           Every trade, quote and minute bar, pushed.
//   2. Alpaca REST polling — crypto without keys: a snapshot every 2s.
//   3. The simulator       — stocks without keys, and TSX-only XEQT. Reads
//                           the existing 3-second ticker in marketStore.
//
// Busy symbols can send dozens of messages a second. Writing each one to
// React state would re-render the screen constantly, so messages update
// module-level working copies and a 250 ms timer flushes them to the store
// in one batch. The same flush hands each changed quote to the order engine
// so working orders fill against live prices.
// ---------------------------------------------------------------------------

export type FeedStatus = 'off' | 'connecting' | 'live' | 'polling' | 'error';
export type HistoryState = 'loading' | 'ready' | 'error';

const DEFAULT_WATCHLIST = ['BTC', 'ETH', 'SOL', 'DOGE', 'QQQ', 'VOO', 'NVDA', 'TSLA', 'AAPL', 'AMD', 'PLTR', 'COIN'];
const FLUSH_MS = 250;
const CRYPTO_POLL_MS = 2000;
const SNAPSHOT_REFRESH_MS = 30_000;
const HOUR = 3_600_000;

interface LiveFeedState {
  keys: AlpacaKeys | null;
  watchlist: string[];
  selected: string;
  quotes: Record<string, LiveQuote>;
  candles: Record<string, Candle[]>;
  history: Record<string, HistoryState>;
  stockStatus: FeedStatus;
  cryptoStatus: FeedStatus;
  statusDetail: string | null;

  /** Verify and save keys. Returns an error message, or null on success. */
  connect: (keys: AlpacaKeys) => Promise<string | null>;
  disconnect: () => void;
  select: (symbol: string) => void;
  /** Add a ticker to the watchlist. Returns an error message, or null. */
  addSymbol: (input: string) => string | null;
  removeSymbol: (symbol: string) => void;
}

export const useLiveFeedStore = create<LiveFeedState>()(
  persist(
    (set, get) => ({
      keys: null,
      watchlist: DEFAULT_WATCHLIST,
      selected: 'BTC',
      quotes: {},
      candles: {},
      history: {},
      stockStatus: 'off',
      cryptoStatus: 'off',
      statusDetail: null,

      connect: async (keys) => {
        const clean = { key: keys.key.trim(), secret: keys.secret.trim() };
        if (!clean.key || !clean.secret) return 'Enter both the API key ID and the secret key.';
        try {
          await verifyKeys(clean);
        } catch (e) {
          return e instanceof Error ? e.message : 'Could not reach Alpaca.';
        }
        set({ keys: clean });
        if (started) reconfigure();
        return null;
      },

      disconnect: () => {
        set({ keys: null });
        if (started) reconfigure();
      },

      // The feed controller subscribes to watchlist/selected changes.
      select: (symbol) => set({ selected: symbol }),

      addSymbol: (input) => {
        const sym = normalizeTicker(input);
        if (!sym) return 'That doesn’t look like a ticker.';
        if (!sourceFor(sym, !!get().keys)) {
          return `Connect Alpaca to trade ${sym}. Without keys, only Stackd’s built-in assets are available.`;
        }
        if (!get().watchlist.includes(sym)) set((s) => ({ watchlist: [...s.watchlist, sym] }));
        get().select(sym);
        return null;
      },

      removeSymbol: (symbol) => {
        set((s) => ({ watchlist: s.watchlist.filter((w) => w !== symbol) }));
      },
    }),
    {
      name: 'stackd-livefeed',
      version: 1,
      // Live prices are never persisted — only settings.
      partialize: (s) => ({ keys: s.keys, watchlist: s.watchlist, selected: s.selected }),
    },
  ),
);

// ============================ feed controller =============================

let started = false;
let stockStream: AlpacaStream | null = null;
let cryptoStream: AlpacaStream | null = null;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let generation = 0; // bumps on reconfigure so stale async results are dropped

// Working copies, flushed to the store every FLUSH_MS.
let quotes: Record<string, LiveQuote> = {};
let candles: Record<string, Candle[]> = {};
const dirty = new Set<string>();
let active: string[] = [];
let lastSimPrices: Record<string, number> = {};

const keys = () => useLiveFeedStore.getState().keys;
const hasKeys = () => !!keys();

/** Can this symbol's orders fill right now? */
export function canTradeNow(symbol: string): boolean {
  const source = sourceFor(symbol, hasKeys());
  if (source === 'sim' || isCrypto(symbol)) return true;
  return stockSession(Date.now()) === 'regular';
}

/** The symbols that need prices: watchlist, chart, positions, working orders. */
function activeSymbols(): string[] {
  const feed = useLiveFeedStore.getState();
  const acct = useDayTradeStore.getState();
  const all = new Set([
    ...feed.watchlist,
    feed.selected,
    ...acct.positions.map((p) => p.symbol),
    ...acct.orders.filter((o) => o.status === 'open').map((o) => o.symbol),
  ]);
  return [...all].filter((s) => sourceFor(s, hasKeys()) !== null);
}

function setStatus(patch: Partial<Pick<LiveFeedState, 'stockStatus' | 'cryptoStatus' | 'statusDetail'>>) {
  useLiveFeedStore.setState(patch);
}

function streamStatus(kind: 'stockStatus' | 'cryptoStatus') {
  return (s: StreamStatus, detail?: string) => {
    const map: Record<StreamStatus, FeedStatus> = { connecting: 'connecting', live: 'live', error: 'error', closed: 'off' };
    setStatus({ [kind]: map[s], statusDetail: detail ?? (s === 'live' ? null : useLiveFeedStore.getState().statusDetail) });
  };
}

function blankQuote(symbol: string, price: number, source: LiveQuote['source']): LiveQuote {
  return {
    symbol,
    source,
    last: price,
    bid: 0,
    ask: 0,
    bidSize: 0,
    askSize: 0,
    prevClose: price,
    open: price,
    high: price,
    low: price,
    volume: 0,
    ts: Date.now(),
  };
}

function touch(symbol: string, q: LiveQuote) {
  quotes[symbol] = q;
  dirty.add(symbol);
}

// --------------------------- Alpaca handlers ------------------------------

function onStreamMessage(m: StreamMessage) {
  if (m.kind === 'trade') {
    const q = quotes[m.symbol] ?? blankQuote(m.symbol, m.price, 'alpaca');
    touch(m.symbol, {
      ...q,
      last: m.price,
      high: Math.max(q.high, m.price),
      low: Math.min(q.low, m.price),
      volume: q.volume + m.size,
      ts: m.ts,
    });
    candles[m.symbol] = applyTrade(candles[m.symbol] ?? [], m.price, m.size, m.ts);
  } else if (m.kind === 'quote') {
    const q = quotes[m.symbol];
    if (!q) return; // wait for a snapshot or trade to establish a price
    const next = { ...q, bid: m.bid, ask: m.ask, bidSize: m.bidSize, askSize: m.askSize };
    // Crypto: price off the midpoint (see parseSnapshot for why).
    if (isCrypto(m.symbol) && m.bid > 0 && m.ask >= m.bid) {
      const mid = (m.bid + m.ask) / 2;
      Object.assign(next, { last: mid, high: Math.max(q.high, mid), low: Math.min(q.low, mid), ts: m.ts });
      candles[m.symbol] = applyTrade(candles[m.symbol] ?? [], mid, 0, m.ts);
    }
    touch(m.symbol, next);
  } else if (m.kind === 'bar') {
    candles[m.symbol] = upsertCandle(candles[m.symbol] ?? [], m.candle);
    dirty.add(m.symbol);
  }
}

function applySnapshot(symbol: string, s: Snapshot) {
  const q = quotes[symbol];
  // Don't let a slower REST response roll back a newer streamed price.
  const newer = !q || s.ts >= q.ts;
  touch(symbol, {
    symbol,
    source: 'alpaca',
    last: newer ? s.last : q.last,
    bid: newer || !q.bid ? s.bid : q.bid,
    ask: newer || !q.ask ? s.ask : q.ask,
    bidSize: newer ? s.bidSize : q.bidSize,
    askSize: newer ? s.askSize : q.askSize,
    prevClose: s.prevClose,
    open: s.open,
    high: Math.max(s.high, q?.high ?? 0),
    low: q ? Math.min(s.low, q.low) : s.low,
    volume: Math.max(s.volume, q?.volume ?? 0),
    ts: newer ? s.ts : q.ts,
  });
  if (newer && (!q || s.last !== q.last)) {
    candles[symbol] = applyTrade(candles[symbol] ?? [], s.last, 0, s.ts);
  }
}

async function loadSnapshots(symbols: string[], crypto: boolean) {
  if (!symbols.length) return;
  const gen = generation;
  try {
    const snaps = await fetchSnapshots(symbols, crypto, keys() ?? undefined);
    if (gen !== generation) return;
    for (const [sym, snap] of Object.entries(snaps)) applySnapshot(sym, snap);
    if (crypto && !hasKeys()) setStatus({ cryptoStatus: 'polling' });
  } catch (e) {
    if (gen !== generation) return;
    const msg = e instanceof Error ? e.message : 'Network error';
    if (crypto && !hasKeys()) setStatus({ cryptoStatus: 'error', statusDetail: msg });
    else setStatus({ statusDetail: msg });
  }
}

async function loadHistory(symbol: string) {
  const store = useLiveFeedStore.getState();
  if (store.history[symbol] === 'loading' || store.history[symbol] === 'ready') return;
  const gen = generation;
  useLiveFeedStore.setState((s) => ({ history: { ...s.history, [symbol]: 'loading' } }));
  const crypto = isCrypto(symbol);
  try {
    // Stocks: 4 days covers a weekend plus the last session. Crypto trades
    // around the clock, so one day is already ~1,440 candles.
    const since = Date.now() - (crypto ? 24 : 96) * HOUR;
    const hist = await fetchMinuteBars(symbol, crypto, since, keys() ?? undefined);
    if (gen !== generation) return;
    const lastT = hist[hist.length - 1]?.t ?? 0;
    const live = (candles[symbol] ?? []).filter((c) => c.t > lastT);
    candles[symbol] = [...hist, ...live];
    dirty.add(symbol);
    useLiveFeedStore.setState((s) => ({ history: { ...s.history, [symbol]: 'ready' } }));
  } catch {
    if (gen !== generation) return;
    useLiveFeedStore.setState((s) => ({ history: { ...s.history, [symbol]: 'error' } }));
  }
}

// ----------------------------- simulator path -----------------------------

function simHalfSpread(symbol: string): number {
  return getAsset(symbol).type === 'etf' ? 0.0001 : 0.0003;
}

function seedSim(symbol: string, price: number) {
  const path = getIntradayHistory(symbol, price);
  const base = getAsset(symbol).type === 'etf' ? 40_000 : 15_000;
  const series = candlesFromPath(path, (i) => Math.round(base * (0.5 + ((i * 9301 + 49297) % 233280) / 233280)));
  candles[symbol] = series;
  const prevClose = useMarketStore.getState().quotes[symbol]?.prevClose ?? price;
  quotes[symbol] = {
    ...blankQuote(symbol, price, 'sim'),
    prevClose,
    open: series[0]?.o ?? price,
    high: Math.max(...series.map((c) => c.h), price),
    low: Math.min(...series.map((c) => c.l), price),
    volume: series.reduce((sum, c) => sum + c.v, 0),
  };
  useLiveFeedStore.setState((s) => ({ history: { ...s.history, [symbol]: 'ready' } }));
}

function onSimTick() {
  const market = useMarketStore.getState().quotes;
  for (const symbol of active) {
    if (sourceFor(symbol, hasKeys()) !== 'sim') continue;
    const price = market[symbol]?.price;
    if (!price) continue;
    if (!quotes[symbol] || quotes[symbol].source !== 'sim') seedSim(symbol, price);
    if (lastSimPrices[symbol] === price) continue;
    lastSimPrices[symbol] = price;
    const q = quotes[symbol];
    const h = simHalfSpread(symbol);
    const size = Math.round(50 + Math.random() * 400);
    touch(symbol, {
      ...q,
      last: price,
      bid: price * (1 - h),
      ask: price * (1 + h),
      bidSize: Math.round(1 + Math.random() * 9) * 100,
      askSize: Math.round(1 + Math.random() * 9) * 100,
      high: Math.max(q.high, price),
      low: Math.min(q.low, price),
      volume: q.volume + size,
      ts: Date.now(),
    });
    candles[symbol] = applyTrade(candles[symbol] ?? [], price, size, Date.now());
  }
}

// ------------------------------- lifecycle --------------------------------

function flush() {
  if (!dirty.size) return;
  const changed = [...dirty];
  dirty.clear();
  useLiveFeedStore.setState({ quotes: { ...quotes }, candles: { ...candles } });
  const trader = useDayTradeStore.getState();
  for (const symbol of changed) {
    const q = quotes[symbol];
    if (q) trader.onQuote(symbol, tradableBook(q), canTradeNow(symbol));
  }
}

let lastActiveKey = '';

function syncSymbols() {
  active = activeSymbols();
  const key = active.join(',') + '|' + useLiveFeedStore.getState().selected;
  if (key === lastActiveKey) return;
  lastActiveKey = key;

  const alpaca = active.filter((s) => sourceFor(s, hasKeys()) === 'alpaca');
  const stocks = alpaca.filter((s) => !isCrypto(s));
  const crypto = alpaca.filter(isCrypto);

  stockStream?.setSymbols(stocks);
  cryptoStream?.setSymbols(crypto);

  // Snapshots for anything we have no price for yet.
  loadSnapshots(stocks.filter((s) => !quotes[s]), false);
  loadSnapshots(crypto.filter((s) => !quotes[s]), true);
  onSimTick();

  const selected = useLiveFeedStore.getState().selected;
  if (sourceFor(selected, hasKeys()) === 'alpaca') loadHistory(selected);
}

/** Tear everything down and rebuild for the current keys. */
function reconfigure() {
  generation++;
  stockStream?.close();
  cryptoStream?.close();
  stockStream = cryptoStream = null;
  clearInterval(pollTimer);
  quotes = {};
  candles = {};
  lastSimPrices = {};
  lastActiveKey = '';
  useLiveFeedStore.setState({ quotes: {}, candles: {}, history: {}, statusDetail: null });

  const k = keys();
  if (k) {
    stockStream = new AlpacaStream(STOCK_STREAM_URL, k, false, onStreamMessage, streamStatus('stockStatus'));
    cryptoStream = new AlpacaStream(CRYPTO_STREAM_URL, k, true, onStreamMessage, streamStatus('cryptoStatus'));
    stockStream.connect();
    cryptoStream.connect();
  } else {
    setStatus({ stockStatus: 'off', cryptoStatus: 'connecting' });
    // No keys: poll crypto snapshots instead of streaming.
    pollTimer = setInterval(() => {
      const crypto = active.filter(isCrypto);
      loadSnapshots(crypto, true);
    }, CRYPTO_POLL_MS);
  }
  syncSymbols();
}

/** Start the feed once; it keeps running so working orders can fill on any page. */
export function startLiveFeed() {
  if (started) return;
  started = true;
  useMarketStore.getState().startTicker();
  useMarketStore.subscribe(onSimTick);
  // Positions, orders, watchlist or chart symbol changed → resubscribe.
  useDayTradeStore.subscribe(syncSymbols);
  useLiveFeedStore.subscribe((s, prev) => {
    if (s.watchlist !== prev.watchlist || s.selected !== prev.selected) syncSymbols();
  });
  setInterval(flush, FLUSH_MS);
  // Keep day stats (volume, prev close) fresh, and prices moving even when
  // the stream is quiet (e.g. after hours).
  setInterval(() => {
    const alpaca = active.filter((s) => sourceFor(s, hasKeys()) === 'alpaca');
    if (hasKeys()) {
      loadSnapshots(alpaca.filter((s) => !isCrypto(s)), false);
      loadSnapshots(alpaca.filter(isCrypto), true);
    }
  }, SNAPSHOT_REFRESH_MS);
  setInterval(() => useDayTradeStore.getState().expire(), 15_000);
  useDayTradeStore.getState().expire();
  reconfigure();
}
