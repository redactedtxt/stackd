import { useEffect, useMemo, useState } from 'react';
import { Database, Plus, X } from 'lucide-react';
import type { OrderSide } from '../types';
import { CandleChart, type PriceLine } from '../components/trade/CandleChart';
import { OrderTicket } from '../components/trade/OrderTicket';
import { Blotter } from '../components/trade/Blotter';
import { DataConnection, StatusDot } from '../components/trade/DataConnection';
import { aggregate } from '../lib/live/candles';
import { nextOpenLabel, nyTime, phaseLabel, stockSession } from '../lib/live/marketHours';
import { dayChange, tradableBook, type LiveQuote } from '../lib/live/quotes';
import { assetLabel, isCrypto, sourceFor } from '../lib/live/symbols';
import { fmtCompact, fmtNum, fmtPct, fmtSignedUsd, fmtUsd } from '../lib/format';
import { startLiveFeed, useLiveFeedStore } from '../stores/liveFeedStore';
import { useDayTradeStore } from '../stores/dayTradeStore';

// ---------------------------------------------------------------------------
// The day-trading screen, laid out like a desktop broker platform:
//
//   ┌ account bar: equity · cash · buying power · P&L ──────────────────┐
//   │ watchlist │ quote header + candlestick chart │ order ticket       │
//   └ positions · orders · executions · scorecard ──────────────────────┘
//
// Prices come from lib/live via liveFeedStore (real Alpaca data where
// available, the simulator otherwise); orders go to dayTradeStore.
// ---------------------------------------------------------------------------

const TIMEFRAMES = [1, 5, 15];

export function Trade() {
  const feed = useLiveFeedStore();
  const acct = useDayTradeStore();
  const [tf, setTf] = useState(1);
  const [showData, setShowData] = useState(false);
  const [preset, setPreset] = useState<{ side: OrderSide; qty: number; key: number }>();

  useEffect(() => startLiveFeed(), []);

  const symbol = feed.selected;
  const quote = feed.quotes[symbol];
  const raw = feed.candles[symbol];
  const candles = useMemo(() => aggregate(raw ?? [], tf), [raw, tf]);
  const position = acct.positions.find((p) => p.symbol === symbol);

  const lines: PriceLine[] = [];
  if (position) lines.push({ price: position.avgCost, label: `AVG ${position.qty}`, color: '#a7afcb', dashed: true });
  for (const o of acct.orders) {
    if (o.status !== 'open' || o.symbol !== symbol) continue;
    const color = o.side === 'buy' ? '#38bdf8' : '#f59e0b';
    if (o.stopPrice && !o.triggered) lines.push({ price: o.stopPrice, label: `${o.side.toUpperCase()} STOP`, color, dashed: true });
    if (o.limitPrice) lines.push({ price: o.limitPrice, label: `${o.side.toUpperCase()} LMT`, color });
  }

  const select = (s: string) => feed.select(s);
  const closePosition = (s: string, side: OrderSide, qty: number) => {
    feed.select(s);
    setPreset({ side, qty, key: Date.now() });
  };

  return (
    <div className="space-y-3 animate-fade-up">
      <AccountBar quotes={feed.quotes} onData={() => setShowData(true)} />

      {/* 1 column on phones, chart + ticket on laptops, all three on wide screens. */}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px] 2xl:grid-cols-[220px_minmax(0,1fr)_300px]">
        <div className="order-3 lg:col-span-2 2xl:order-1 2xl:col-span-1">
          <Watchlist quotes={feed.quotes} />
        </div>

        <div className="order-1 min-w-0 space-y-3 2xl:order-2">
          <div className="card !p-3">
            <QuoteHeader symbol={symbol} quote={quote} />
            <div className="mt-3 flex items-center justify-between">
              <div className="flex gap-1">
                {TIMEFRAMES.map((m) => (
                  <button key={m} onClick={() => setTf(m)} className={tf === m ? 'chip-on !py-1' : 'chip-off !py-1'}>
                    {m}m
                  </button>
                ))}
              </div>
              {feed.history[symbol] === 'loading' && <span className="text-xs text-ink-500">Loading history…</span>}
              {feed.history[symbol] === 'error' && (
                <span className="text-xs text-loss">Couldn’t load history. Live candles will still build.</span>
              )}
            </div>
            <div className="mt-2">
              <CandleChart candles={candles} minutes={tf} lines={lines} />
            </div>
          </div>
        </div>

        <div className="order-2 2xl:order-3">
          <div className="card !p-4">
            <OrderTicket symbol={symbol} quote={quote} preset={preset} />
          </div>
        </div>
      </div>

      <Blotter quotes={feed.quotes} onSelect={select} onClose={closePosition} />

      {showData && <DataConnection onClose={() => setShowData(false)} />}
    </div>
  );
}

// ------------------------------ account bar -------------------------------

function AccountBar({ quotes, onData }: { quotes: Record<string, LiveQuote>; onData: () => void }) {
  const acct = useDayTradeStore();
  const feed = useLiveFeedStore();
  const today = nyTime(Date.now()).date;

  let marketValue = 0;
  let openPnl = 0;
  for (const p of acct.positions) {
    const last = quotes[p.symbol]?.last ?? p.avgCost;
    marketValue += last * p.qty;
    openPnl += (last - p.avgCost) * p.qty;
  }
  const equity = acct.cash + marketValue;
  const realizedToday = acct.executions
    .filter((e) => e.side === 'sell' && nyTime(e.ts).date === today)
    .reduce((s, e) => s + e.realizedPnl, 0);
  const reserved = acct.orders
    .filter((o) => o.status === 'open' && o.side === 'buy')
    .reduce((s, o) => s + o.qty * (o.limitPrice ?? o.stopPrice ?? 0), 0);

  const stats = [
    { label: 'Equity', value: fmtUsd(equity) },
    { label: 'Cash', value: fmtUsd(acct.cash) },
    { label: 'Buying power', value: fmtUsd(Math.max(0, acct.cash - reserved)) },
    { label: 'Open P&L', value: fmtSignedUsd(openPnl), tone: openPnl },
    { label: 'Realized today', value: fmtSignedUsd(realizedToday), tone: realizedToday },
    { label: 'Since reset', value: fmtSignedUsd(equity - acct.startingCash), tone: equity - acct.startingCash },
  ];

  return (
    <div className="card flex flex-wrap items-center gap-x-6 gap-y-2 !px-4 !py-3">
      <div>
        <h1 className="font-display text-lg font-bold leading-tight">Day Trade</h1>
        <p className="text-[11px] text-ink-500">Paper account · USD</p>
      </div>
      {stats.map((s) => (
        <div key={s.label}>
          <p className="text-[11px] text-ink-500">{s.label}</p>
          <p
            className={`font-display text-sm font-bold tabular-nums ${
              s.tone === undefined ? '' : s.tone > 0 ? 'gain' : s.tone < 0 ? 'loss-text' : ''
            }`}
          >
            {s.value}
          </p>
        </div>
      ))}
      <button onClick={onData} className="btn-ghost ml-auto !rounded-lg !px-3 !py-1.5 text-xs">
        <Database size={14} />
        <span className="flex items-center gap-1.5">
          <StatusDot status={feed.cryptoStatus} /> Crypto
        </span>
        <span className="flex items-center gap-1.5">
          <StatusDot status={feed.keys ? feed.stockStatus : 'off'} /> {feed.keys ? 'Stocks' : 'Stocks: simulated'}
        </span>
      </button>
    </div>
  );
}

// ------------------------------ quote header ------------------------------

function SourceBadge({ symbol }: { symbol: string }) {
  const hasKeys = !!useLiveFeedStore((s) => s.keys);
  const source = sourceFor(symbol, hasKeys);
  if (source === 'sim') {
    return <span className="rounded bg-ink-800 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-ink-300">SIMULATED</span>;
  }
  return (
    <span className="rounded bg-brand-500/15 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-brand-400">
      LIVE{isCrypto(symbol) ? '' : ' · IEX'}
    </span>
  );
}

function SessionPill({ symbol }: { symbol: string }) {
  const hasKeys = !!useLiveFeedStore((s) => s.keys);
  const now = Date.now();
  let text: string;
  let on = true;
  if (isCrypto(symbol)) text = '24/7 market';
  else if (sourceFor(symbol, hasKeys) === 'sim') text = 'Practice market · always open';
  else {
    const phase = stockSession(now);
    on = phase === 'regular';
    // Orders only fill in the regular session, so say when that is.
    text = on ? phaseLabel(phase) : `${phaseLabel(phase)} · orders work from ${nextOpenLabel(now)}`;
  }
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-ink-400">
      <span className={`h-1.5 w-1.5 rounded-full ${on ? 'bg-brand-400' : 'bg-amber-400'}`} />
      {text}
    </span>
  );
}

function QuoteHeader({ symbol, quote }: { symbol: string; quote: LiveQuote | undefined }) {
  const ch = quote ? dayChange(quote) : null;
  const book = quote ? tradableBook(quote) : null;
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <div className="flex items-center gap-2">
          <h2 className="font-display text-xl font-bold">{symbol}</h2>
          <SourceBadge symbol={symbol} />
        </div>
        <p className="text-xs text-ink-400">{assetLabel(symbol)}</p>
        <SessionPill symbol={symbol} />
      </div>
      <div className="text-right">
        <p className="font-display text-2xl font-bold tabular-nums">{quote ? fmtNum(quote.last) : '—'}</p>
        {ch && (
          <p className={`text-sm font-semibold tabular-nums ${ch.abs >= 0 ? 'gain' : 'loss-text'}`}>
            {ch.abs >= 0 ? '+' : '−'}
            {fmtNum(Math.abs(ch.abs), quote!.last)} ({fmtPct(ch.pct)})
          </p>
        )}
      </div>
      {quote && book && (
        <dl className="grid w-full grid-cols-3 gap-x-4 gap-y-1 text-xs tabular-nums md:grid-cols-6">
          <Stat label="Bid" value={`${fmtNum(book.bid)}${book.estimated ? '' : ` × ${fmtSize(quote.bidSize)}`}`} />
          <Stat label="Ask" value={`${fmtNum(book.ask)}${book.estimated ? '' : ` × ${fmtSize(quote.askSize)}`}`} />
          <Stat
            label={book.estimated ? 'Spread (est.)' : 'Spread'}
            value={fmtNum(book.ask - book.bid, book.last)}
            title={book.estimated ? 'No usable quote from the exchange; using last trade ± 0.05%.' : undefined}
          />
          <Stat label="Open" value={fmtNum(quote.open)} />
          <Stat label="High / Low" value={`${fmtNum(quote.high)} / ${fmtNum(quote.low)}`} />
          <Stat label="Volume" value={fmtSize(quote.volume)} />
        </dl>
      )}
    </div>
  );
}

/** Share counts are whole; coin sizes are often fractions of a coin. */
function fmtSize(n: number): string {
  return n > 0 && n < 100 && !Number.isInteger(n) ? n.toFixed(n < 1 ? 4 : 2) : fmtCompact(n);
}

function Stat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div title={title}>
      <dt className="text-[10px] uppercase tracking-wide text-ink-500">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

// ------------------------------- watchlist --------------------------------

function Watchlist({ quotes }: { quotes: Record<string, LiveQuote> }) {
  const feed = useLiveFeedStore();
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const add = () => {
    const err = feed.addSymbol(input);
    setError(err);
    if (!err) setInput('');
  };

  return (
    <div className="card !p-0">
      <form
        className="flex gap-1 border-b border-ink-800 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          className="input !rounded-lg !px-3 !py-1.5 text-xs uppercase"
          placeholder="Add ticker"
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setError(null);
          }}
        />
        <button className="rounded-lg bg-ink-800 px-2 hover:bg-ink-700" aria-label="Add to watchlist">
          <Plus size={14} />
        </button>
      </form>
      {error && <p className="px-3 pt-2 text-[11px] text-loss">{error}</p>}
      <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 2xl:block 2xl:max-h-[560px] 2xl:divide-y 2xl:divide-ink-800 2xl:overflow-y-auto">
        {feed.watchlist.map((s) => {
          const q = quotes[s];
          const ch = q ? dayChange(q) : null;
          const live = sourceFor(s, !!feed.keys) === 'alpaca';
          return (
            <li key={s} className="group relative">
              <button
                onClick={() => feed.select(s)}
                className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs transition-colors hover:bg-ink-800/50 ${
                  feed.selected === s ? 'bg-brand-500/10' : ''
                }`}
              >
                <span className="flex items-center gap-1.5 font-semibold">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${live ? 'bg-brand-400' : 'bg-ink-600'}`}
                    title={live ? 'Live price' : 'Simulated price'}
                  />
                  {s}
                </span>
                <span className="text-right tabular-nums">
                  <span className="block">{q ? fmtNum(q.last) : '—'}</span>
                  {ch && <span className={`block text-[10px] ${ch.pct >= 0 ? 'gain' : 'loss-text'}`}>{fmtPct(ch.pct)}</span>}
                </span>
              </button>
              <button
                onClick={() => feed.removeSymbol(s)}
                className="absolute left-0 top-1/2 hidden -translate-y-1/2 rounded p-0.5 text-ink-500 hover:text-loss group-hover:block"
                aria-label={`Remove ${s}`}
              >
                <X size={10} />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="border-t border-ink-800 px-3 py-2 text-[10px] leading-snug text-ink-500">
        <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-brand-400" /> live ·{' '}
        <span className="mx-1 inline-block h-1.5 w-1.5 rounded-full bg-ink-600" /> simulated
      </p>
    </div>
  );
}
