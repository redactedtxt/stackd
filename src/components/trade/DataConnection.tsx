import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, KeyRound, X } from 'lucide-react';
import { useLiveFeedStore, type FeedStatus } from '../../stores/liveFeedStore';

// ---------------------------------------------------------------------------
// "Bring your own key" panel. Stackd has no server, so live stock data comes
// from the user's own free Alpaca account. Keys are checked with one test
// request, then saved in this browser only (localStorage) and sent nowhere
// except Alpaca.
// ---------------------------------------------------------------------------

const STATUS_TEXT: Record<FeedStatus, string> = {
  off: 'Off',
  connecting: 'Connecting…',
  live: 'Live (streaming)',
  polling: 'Live (refreshing every 2s)',
  error: 'Error',
};

export function StatusDot({ status }: { status: FeedStatus }) {
  const color =
    status === 'live' || status === 'polling'
      ? 'bg-brand-400'
      : status === 'connecting'
        ? 'bg-amber-400 animate-pulse-soft'
        : status === 'error'
          ? 'bg-loss'
          : 'bg-ink-600';
  return <span className={`inline-block h-2 w-2 rounded-full ${color}`} />;
}

export function DataConnection({ onClose }: { onClose: () => void }) {
  const feed = useLiveFeedStore();
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = async () => {
    setBusy(true);
    setError(null);
    const err = await feed.connect({ key, secret });
    setBusy(false);
    if (err) setError(err);
    else {
      setKey('');
      setSecret('');
    }
  };

  // Portal to <body>: the page's fade-in animation uses a transform, which
  // would otherwise make this `position: fixed` overlay relative to the page.
  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink-950/70 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="card w-full max-w-md space-y-4 !p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h2 className="font-display text-lg font-bold">Market data</h2>
            <p className="text-xs text-ink-400">Where the trade screen gets its prices.</p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1 text-ink-400 hover:bg-ink-800" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <dl className="space-y-2 rounded-xl bg-ink-800/50 p-3 text-sm">
          <div className="flex items-center justify-between">
            <dt>Crypto</dt>
            <dd className="flex items-center gap-2 text-xs">
              <StatusDot status={feed.cryptoStatus} /> {STATUS_TEXT[feed.cryptoStatus]}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt>US stocks &amp; ETFs</dt>
            <dd className="flex items-center gap-2 text-xs">
              <StatusDot status={feed.keys ? feed.stockStatus : 'off'} />
              {feed.keys ? STATUS_TEXT[feed.stockStatus] : 'Simulated'}
            </dd>
          </div>
          {feed.statusDetail && <p className="text-xs text-loss">{feed.statusDetail}</p>}
        </dl>

        {feed.keys ? (
          <div className="space-y-3">
            <p className="text-sm text-ink-300">
              Connected with key <code className="rounded bg-ink-800 px-1">{feed.keys.key.slice(0, 6)}…</code>. Stock
              prices are real-time from the IEX exchange.
            </p>
            <button className="btn-ghost w-full" onClick={feed.disconnect}>
              Disconnect and forget keys
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm leading-relaxed text-ink-300">
              Crypto prices are already live. For real-time <b>stock</b> prices, connect a free Alpaca account:
            </p>
            <ol className="list-decimal space-y-1 pl-5 text-xs leading-relaxed text-ink-400">
              <li>Sign up at Alpaca (free, no deposit needed for market data).</li>
              <li>Open your <b>Paper Trading</b> dashboard and generate API keys.</li>
              <li>Paste both keys below.</li>
            </ol>
            <a
              href="https://app.alpaca.markets/signup"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-brand-400 hover:underline"
            >
              alpaca.markets <ExternalLink size={12} />
            </a>
            <input className="input" placeholder="API key ID" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
            <input
              className="input"
              placeholder="Secret key"
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              autoComplete="off"
            />
            {error && <p className="text-xs text-loss">{error}</p>}
            <button className="btn-primary w-full" disabled={busy || !key || !secret} onClick={connect}>
              <KeyRound size={16} /> {busy ? 'Checking keys…' : 'Connect'}
            </button>
            <p className="text-[11px] leading-relaxed text-ink-500">
              Keys are saved only in this browser and sent only to Alpaca. Use paper-trading keys: they can read market
              data but can&apos;t touch real money.
            </p>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
