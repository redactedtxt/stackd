import type { Candle } from './candles';

// ---------------------------------------------------------------------------
// Alpaca market-data client: REST for history and snapshots, WebSocket for
// the live stream. Talks to Alpaca straight from the browser — their data
// API allows cross-origin requests, so no backend or proxy is needed.
//
// Free plan facts that shape the design:
//  • Stocks come from the IEX exchange only. Prices are real and real-time,
//    but IEX handles a small slice of US volume, so its bid/ask can be wider
//    than the full-market quote and quiet stocks may go minutes between
//    trades. Stocks need an API key.
//  • Crypto REST data needs no key at all, which is why live BTC/ETH works
//    on the public demo. The crypto WebSocket does need a key.
//  • One WebSocket connection per account, up to 30 stock symbols.
// ---------------------------------------------------------------------------

export interface AlpacaKeys {
  key: string;
  secret: string;
}

export const DATA_URL = 'https://data.alpaca.markets';
export const STOCK_STREAM_URL = 'wss://stream.data.alpaca.markets/v2/iex';
export const CRYPTO_STREAM_URL = 'wss://stream.data.alpaca.markets/v1beta3/crypto/us';
export const MAX_STREAM_SYMBOLS = 30;

/** Stackd's "BTC" ↔ Alpaca's "BTC/USD". Stocks map to themselves. */
export function toAlpacaSymbol(symbol: string, crypto: boolean): string {
  return crypto ? `${symbol}/USD` : symbol;
}
export function fromAlpacaSymbol(s: string): string {
  return s.endsWith('/USD') ? s.slice(0, -4) : s;
}

// ------------------------------- parsing ----------------------------------

export type StreamMessage =
  | { kind: 'trade'; symbol: string; price: number; size: number; ts: number }
  | { kind: 'quote'; symbol: string; bid: number; ask: number; bidSize: number; askSize: number; ts: number }
  | { kind: 'bar'; symbol: string; candle: Candle }
  | { kind: 'connected' }
  | { kind: 'authenticated' }
  | { kind: 'subscribed' }
  | { kind: 'error'; code: number; message: string };

/** Parse one WebSocket text frame (always a JSON array of messages). */
export function parseStreamFrame(text: string): StreamMessage[] {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const out: StreamMessage[] = [];
  for (const m of Array.isArray(raw) ? raw : [raw]) {
    switch (m?.T) {
      case 't':
        out.push({ kind: 'trade', symbol: fromAlpacaSymbol(m.S), price: m.p, size: m.s ?? 0, ts: Date.parse(m.t) });
        break;
      case 'q':
        out.push({
          kind: 'quote',
          symbol: fromAlpacaSymbol(m.S),
          bid: m.bp,
          ask: m.ap,
          bidSize: m.bs ?? 0,
          askSize: m.as ?? 0,
          ts: Date.parse(m.t),
        });
        break;
      case 'b':
      case 'u': // "updated bar": a late correction to a bar already sent
        out.push({ kind: 'bar', symbol: fromAlpacaSymbol(m.S), candle: barToCandle(m) });
        break;
      case 'success':
        if (m.msg === 'connected') out.push({ kind: 'connected' });
        if (m.msg === 'authenticated') out.push({ kind: 'authenticated' });
        break;
      case 'subscription':
        out.push({ kind: 'subscribed' });
        break;
      case 'error':
        out.push({ kind: 'error', code: m.code, message: m.msg });
        break;
    }
  }
  return out;
}

export function barToCandle(b: any): Candle {
  return { t: Date.parse(b.t), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v ?? 0 };
}

/** Everything the trade screen shows in its quote header. */
export interface Snapshot {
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
  ts: number;
}

/**
 * `useMid`: Alpaca's crypto venue trades rarely, so its last trade can be
 * minutes old while its quote updates constantly. For crypto we price off
 * the bid/ask midpoint whenever the quote is newer than the last trade.
 */
export function parseSnapshot(s: any, useMid = false): Snapshot | null {
  let last = s?.latestTrade?.p ?? s?.minuteBar?.c ?? s?.dailyBar?.c;
  let ts = Date.parse(s?.latestTrade?.t ?? s?.minuteBar?.t ?? new Date().toISOString());
  const q = s?.latestQuote;
  const quoteTs = q?.t ? Date.parse(q.t) : 0;
  if (useMid && q?.bp > 0 && q?.ap >= q?.bp && (!(last > 0) || quoteTs > ts)) {
    last = (q.bp + q.ap) / 2;
    ts = quoteTs;
  }
  if (!(last > 0)) return null;
  return {
    last,
    bid: s.latestQuote?.bp ?? 0,
    ask: s.latestQuote?.ap ?? 0,
    bidSize: s.latestQuote?.bs ?? 0,
    askSize: s.latestQuote?.as ?? 0,
    prevClose: s.prevDailyBar?.c ?? s.dailyBar?.o ?? last,
    open: s.dailyBar?.o ?? last,
    high: s.dailyBar?.h ?? last,
    low: s.dailyBar?.l ?? last,
    volume: s.dailyBar?.v ?? 0,
    ts,
  };
}

// --------------------------------- REST -----------------------------------

export class AlpacaHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function getJson<T>(path: string, keys?: AlpacaKeys): Promise<T> {
  const headers: Record<string, string> = {};
  if (keys) {
    headers['APCA-API-KEY-ID'] = keys.key;
    headers['APCA-API-SECRET-KEY'] = keys.secret;
  }
  const res = await fetch(DATA_URL + path, { headers });
  if (!res.ok) {
    const msg =
      res.status === 401 || res.status === 403
        ? 'Alpaca rejected these API keys.'
        : res.status === 429
          ? 'Alpaca rate limit hit. Slowing down.'
          : `Alpaca returned ${res.status}.`;
    throw new AlpacaHttpError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

function assetPath(crypto: boolean, endpoint: string): string {
  return crypto ? `/v1beta3/crypto/us/${endpoint}` : `/v2/stocks/${endpoint}`;
}

function feedParam(crypto: boolean): string {
  return crypto ? '' : '&feed=iex';
}

export async function fetchSnapshots(
  symbols: string[],
  crypto: boolean,
  keys?: AlpacaKeys,
): Promise<Record<string, Snapshot>> {
  if (!symbols.length) return {};
  const list = symbols.map((s) => toAlpacaSymbol(s, crypto)).join(',');
  const body = await getJson<Record<string, unknown>>(
    `${assetPath(crypto, 'snapshots')}?symbols=${encodeURIComponent(list)}${feedParam(crypto)}`,
    keys,
  );
  // Crypto wraps results in { snapshots: {...} }; stocks return the map directly.
  const map = (crypto ? body.snapshots : body) as Record<string, unknown>;
  const out: Record<string, Snapshot> = {};
  for (const [sym, snap] of Object.entries(map ?? {})) {
    const parsed = parseSnapshot(snap, crypto);
    if (parsed) out[fromAlpacaSymbol(sym)] = parsed;
  }
  return out;
}

/** 1-minute bars since `since`, oldest first, following pagination. */
export async function fetchMinuteBars(
  symbol: string,
  crypto: boolean,
  since: number,
  keys?: AlpacaKeys,
): Promise<Candle[]> {
  const sym = toAlpacaSymbol(symbol, crypto);
  const candles: Candle[] = [];
  let token: string | undefined;
  for (let page = 0; page < 5; page++) {
    const qs =
      `symbols=${encodeURIComponent(sym)}&timeframe=1Min&limit=10000` +
      `&start=${new Date(since).toISOString()}${feedParam(crypto)}` +
      (token ? `&page_token=${encodeURIComponent(token)}` : '');
    const body = await getJson<{ bars: Record<string, unknown[]>; next_page_token?: string }>(
      `${assetPath(crypto, 'bars')}?${qs}`,
      keys,
    );
    for (const b of body.bars?.[sym] ?? []) candles.push(barToCandle(b));
    token = body.next_page_token ?? undefined;
    if (!token) break;
  }
  return candles;
}

/** Cheap key check: one snapshot request that needs valid keys. */
export async function verifyKeys(keys: AlpacaKeys): Promise<void> {
  await getJson(`/v2/stocks/snapshots?symbols=SPY&feed=iex`, keys);
}

// ------------------------------- WebSocket --------------------------------

export type StreamStatus = 'connecting' | 'live' | 'error' | 'closed';

/**
 * One auto-reconnecting stream connection. Authenticates on connect, then
 * keeps the subscription in sync with `setSymbols`.
 */
export class AlpacaStream {
  private ws?: WebSocket;
  private symbols: string[] = [];
  private subscribed: string[] = [];
  private authed = false;
  private stopped = false;
  private retries = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private url: string,
    private keys: AlpacaKeys,
    private crypto: boolean,
    private onMessage: (m: StreamMessage) => void,
    private onStatus: (s: StreamStatus, detail?: string) => void,
  ) {}

  connect() {
    this.stopped = false;
    this.authed = false;
    this.subscribed = [];
    this.onStatus('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onmessage = (ev) => {
      for (const m of parseStreamFrame(String(ev.data))) this.handle(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.stopped) return;
      // Back off 1s, 2s, 4s … capped at 30s.
      const delay = Math.min(30_000, 1000 * 2 ** this.retries++);
      this.onStatus('connecting', `Reconnecting in ${Math.round(delay / 1000)}s…`);
      this.retryTimer = setTimeout(() => this.connect(), delay);
    };
  }

  private handle(m: StreamMessage) {
    if (m.kind === 'connected') {
      this.send({ action: 'auth', key: this.keys.key, secret: this.keys.secret });
    } else if (m.kind === 'authenticated') {
      this.authed = true;
      this.retries = 0;
      this.onStatus('live');
      this.sync();
    } else if (m.kind === 'error') {
      // Auth failures and the one-connection limit won't fix themselves by
      // retrying, so stop instead of hammering the server.
      const fatal = [401, 402, 403, 404, 406, 409].includes(m.code);
      const detail =
        m.code === 406
          ? 'Alpaca allows one live connection per account. Close other tabs using these keys.'
          : m.code === 402
            ? 'Alpaca rejected these API keys.'
            : m.message;
      if (fatal) this.close(false);
      this.onStatus('error', detail);
    } else {
      this.onMessage(m);
    }
  }

  setSymbols(symbols: string[]) {
    this.symbols = symbols.slice(0, MAX_STREAM_SYMBOLS);
    if (this.authed) this.sync();
  }

  private sync() {
    const want = this.symbols.map((s) => toAlpacaSymbol(s, this.crypto));
    const add = want.filter((s) => !this.subscribed.includes(s));
    const remove = this.subscribed.filter((s) => !want.includes(s));
    if (remove.length) this.send({ action: 'unsubscribe', trades: remove, quotes: remove, bars: remove });
    if (add.length) this.send({ action: 'subscribe', trades: add, quotes: add, bars: add });
    this.subscribed = want;
  }

  private send(msg: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  close(announce = true) {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.ws?.close();
    this.ws = undefined;
    if (announce) this.onStatus('closed');
  }
}
