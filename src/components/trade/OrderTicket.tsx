import { useEffect, useState } from 'react';
import type { OrderSide } from '../../types';
import {
  buyingPower,
  estimatePrice,
  isLimitType,
  isStopType,
  sellableQty,
  type OrderDraft,
  type OrderType,
  type TimeInForce,
} from '../../lib/live/orderEngine';
import { tradableBook, type LiveQuote } from '../../lib/live/quotes';
import { allowsFractional, isCrypto } from '../../lib/live/symbols';
import { fmtNum, fmtQty, fmtUsd } from '../../lib/format';
import { useDayTradeStore } from '../../stores/dayTradeStore';
import { canTradeNow } from '../../stores/liveFeedStore';

// ---------------------------------------------------------------------------
// Order entry, broker-style: side, type, quantity, prices, time in force,
// then a review step before the order is sent. Quick-fill buttons copy the
// bid / mid / ask into the price field, which is how day traders actually
// price limit orders.
// ---------------------------------------------------------------------------

const TYPES: { id: OrderType; label: string }[] = [
  { id: 'market', label: 'Market' },
  { id: 'limit', label: 'Limit' },
  { id: 'stop', label: 'Stop' },
  { id: 'stop_limit', label: 'Stop limit' },
];

const TYPE_HELP: Record<OrderType, string> = {
  market: 'Fills now at the best available price: the ask when buying, the bid when selling.',
  limit: 'Fills only at your price or better. It may never fill.',
  stop: 'Waits until the price trades through your stop, then becomes a market order. Used to cut losses.',
  stop_limit: 'Waits for the stop, then becomes a limit order. Protects your price but may not fill in a fast drop.',
};

interface Props {
  symbol: string;
  quote: LiveQuote | undefined;
  /** Pre-fill from elsewhere (e.g. "Close" on a position). */
  preset?: { side: OrderSide; qty: number; key: number };
}

function roundPrice(p: number): string {
  if (!(p > 0)) return '';
  return p < 1 ? p.toFixed(6) : p.toFixed(2);
}

export function OrderTicket({ symbol, quote, preset }: Props) {
  const [side, setSide] = useState<OrderSide>('buy');
  const [type, setType] = useState<OrderType>('limit');
  const [qty, setQty] = useState('');
  const [limit, setLimit] = useState('');
  const [stop, setStop] = useState('');
  const [tif, setTif] = useState<TimeInForce>('day');
  const [review, setReview] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const account = useDayTradeStore();
  const crypto = isCrypto(symbol);
  const fractional = allowsFractional(symbol);
  const book = quote ? tradableBook(quote) : null;
  const open = canTradeNow(symbol);

  // New symbol → fresh buy ticket, limit priced at the current bid.
  useEffect(() => {
    setSide('buy');
    setQty('');
    setStop('');
    setReview(false);
    setError(null);
    setTif(isCrypto(symbol) ? 'gtc' : 'day');
    setLimit(book ? roundPrice(book.bid) : '');
    // Only on symbol change: re-running on every tick would wipe the ticket.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  // If the quote hadn't arrived yet, seed the limit once it does.
  useEffect(() => {
    if (!limit && book) setLimit(roundPrice(side === 'buy' ? book.bid : book.ask));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book === null]);

  useEffect(() => {
    if (!preset) return;
    setSide(preset.side);
    setQty(String(preset.qty));
    setType(open ? 'market' : 'limit');
    setReview(false);
    setError(null);
  }, [preset, open]);

  const draft: OrderDraft = {
    symbol,
    side,
    type,
    qty: Number(qty),
    limitPrice: isLimitType(type) ? Number(limit) : undefined,
    stopPrice: isStopType(type) ? Number(stop) : undefined,
    tif: crypto ? 'gtc' : tif,
  };

  const est = book && draft.qty > 0 ? { value: estimatePrice(draft, book) * draft.qty } : null;

  const bp = buyingPower(account);
  const sellable = sellableQty(account, symbol);

  const maxQty = () => {
    if (!book) return;
    if (side === 'sell') return setQty(String(+sellable.toFixed(6)));
    const px = estimatePrice({ ...draft, qty: 1 }, book);
    const n = (bp - account.commission) / px;
    setQty(String(fractional ? Math.floor(n * 1e4) / 1e4 : Math.max(0, Math.floor(n))));
  };

  const send = () => {
    if (!book) return;
    const err = account.submit(draft, book, open);
    if (err) {
      setError(err);
      setReview(false);
      return;
    }
    setReview(false);
    setQty('');
    setError(null);
  };

  const fill = (which: 'bid' | 'mid' | 'ask', set: (v: string) => void) => {
    if (!book) return;
    const p = which === 'bid' ? book.bid : which === 'ask' ? book.ask : (book.bid + book.ask) / 2;
    set(roundPrice(p));
  };

  const priceField = (label: string, value: string, set: (v: string) => void) => (
    <label className="block">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wide text-ink-400">{label}</span>
        <span className="flex gap-1">
          {(['bid', 'mid', 'ask'] as const).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => fill(w, set)}
              className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase text-ink-400 hover:bg-ink-800 hover:text-ink-200"
            >
              {w}
            </button>
          ))}
        </span>
      </div>
      <input
        className="input mt-1 !rounded-lg !py-2 tabular-nums"
        inputMode="decimal"
        value={value}
        onChange={(e) => {
          set(e.target.value);
          setReview(false);
        }}
        placeholder="0.00"
      />
    </label>
  );

  const buy = side === 'buy';

  return (
    <div className="space-y-3">
      {/* Buy / Sell */}
      <div className="grid grid-cols-2 gap-1 rounded-xl bg-ink-800/50 p-1">
        {(['buy', 'sell'] as const).map((s) => (
          <button
            key={s}
            onClick={() => {
              setSide(s);
              setReview(false);
              setError(null);
            }}
            className={`rounded-lg py-2 font-display text-sm font-bold uppercase transition-colors ${
              side === s
                ? s === 'buy'
                  ? 'bg-brand-500 text-ink-950'
                  : 'bg-loss text-ink-950'
                : 'text-ink-400 hover:text-ink-200'
            }`}
          >
            {s}
          </button>
        ))}
      </div>

      {/* Order type */}
      <div className="grid grid-cols-4 gap-1">
        {TYPES.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              setType(t.id);
              setReview(false);
              setError(null);
            }}
            className={`rounded-lg px-1 py-1.5 text-[11px] font-semibold ${type === t.id ? 'chip-on !rounded-lg' : 'chip-off !rounded-lg'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className="text-[11px] leading-snug text-ink-500">{TYPE_HELP[type]}</p>

      {/* Quantity */}
      <label className="block">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wide text-ink-400">
            Quantity {fractional ? '' : '(shares)'}
          </span>
          <button
            type="button"
            onClick={maxQty}
            className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase text-ink-400 hover:bg-ink-800 hover:text-ink-200"
          >
            Max
          </button>
        </div>
        <input
          className="input mt-1 !rounded-lg !py-2 tabular-nums"
          inputMode={fractional ? 'decimal' : 'numeric'}
          value={qty}
          onChange={(e) => {
            setQty(e.target.value);
            setReview(false);
          }}
          placeholder={fractional ? '0.0000' : '0'}
        />
        {side === 'sell' && (
          <span className="mt-1 block text-[11px] text-ink-500">You can sell {fmtQty(+sellable.toFixed(6))}</span>
        )}
      </label>

      {isStopType(type) && priceField('Stop price', stop, setStop)}
      {isLimitType(type) && priceField('Limit price', limit, setLimit)}

      {/* Time in force */}
      <div className="flex items-center justify-between text-xs">
        <span className="text-[11px] font-medium uppercase tracking-wide text-ink-400">Time in force</span>
        {crypto ? (
          <span className="text-ink-400">GTC (crypto never closes)</span>
        ) : (
          <div className="flex gap-1">
            {(['day', 'gtc'] as const).map((t) => (
              <button key={t} onClick={() => setTif(t)} className={tif === t ? 'chip-on !py-1' : 'chip-off !py-1'}>
                {t.toUpperCase()}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Estimate */}
      <dl className="space-y-1 rounded-xl bg-ink-800/50 p-3 text-xs tabular-nums">
        <div className="flex justify-between">
          <dt className="text-ink-400">Est. {buy ? 'cost' : 'proceeds'}</dt>
          <dd className="font-semibold">{est ? fmtUsd(est.value) : '—'}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-400">Commission</dt>
          <dd>{fmtUsd(account.commission)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-400">Buying power</dt>
          <dd>{fmtUsd(bp)}</dd>
        </div>
      </dl>

      {!open && (
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[11px] leading-snug text-amber-400">
          The market is closed. Limit and stop orders will wait and work when trading opens. DAY orders
          expire at the close.
        </p>
      )}
      {error && <p className="rounded-lg bg-loss/10 px-3 py-2 text-xs text-loss">{error}</p>}

      {review ? (
        <div className="space-y-2 rounded-xl border border-ink-700 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">Review order</p>
          <p className="text-sm">
            <b className={buy ? 'gain' : 'loss-text'}>{buy ? 'BUY' : 'SELL'}</b> {fmtQty(draft.qty)} {symbol} ·{' '}
            {TYPES.find((t) => t.id === type)!.label}
            {draft.stopPrice ? ` · stop ${fmtNum(draft.stopPrice)}` : ''}
            {draft.limitPrice ? ` · limit ${fmtNum(draft.limitPrice)}` : ''} · {draft.tif.toUpperCase()}
          </p>
          {est && <p className="text-xs text-ink-400">About {fmtUsd(est.value)} before commission.</p>}
          <div className="grid grid-cols-2 gap-2">
            <button className="btn-ghost !py-2" onClick={() => setReview(false)}>
              Edit
            </button>
            <button className={`${buy ? 'btn-primary' : 'btn bg-loss text-ink-950 hover:opacity-90'} !py-2`} onClick={send}>
              Send order
            </button>
          </div>
        </div>
      ) : (
        <button
          className={`${buy ? 'btn-primary' : 'btn bg-loss text-ink-950 hover:opacity-90'} w-full`}
          disabled={!book || !(Number(qty) > 0)}
          onClick={() => {
            setError(null);
            setReview(true);
          }}
        >
          Review {buy ? 'buy' : 'sell'}
        </button>
      )}
    </div>
  );
}
