# Architecture

How Stackd is put together, layer by layer. Read this before an interview — every section
maps to a question you might get asked.

```
┌─────────────────────────────────────────────────────────┐
│  Pages (React Router)                                   │
│  Onboarding · Home · Discover · AssetDetail · Activity  │
│  Trade · Learn · Insights · StrategyLab · Profile       │
├─────────────────────────────────────────────────────────┤
│  Shared components                                      │
│  Layout · PriceChart · AllocationDonut · TradeSheet     │
│  AssetRow · Sparkline · Slider · Toasts                 │
│  trade/: CandleChart · OrderTicket · Blotter            │
├──────────────────────────┬──────────────────────────────┤
│  Zustand stores          │  Pure libraries              │
│  marketStore  (quotes)   │  market.ts    (simulation)   │
│  portfolioStore (ledger) │  analytics.ts (metrics)      │
│  userStore    (identity) │  format.ts    (display)      │
│  toastStore   (notices)  │  rng.ts       (seeded PRNG)  │
│  liveFeedStore (live     │  indicators.ts (SMA/EMA/ATR) │
│    prices, Alpaca feed)  │  backtest.ts  (Strategy Lab) │
│  dayTradeStore (USD day- │   └─ runs in a Web Worker    │
│    trading account)      │  live/ (order engine, Alpaca │
│                          │    client, candles, hours)   │
├──────────────────────────┴──────────────────────────────┤
│  Static data: assets.ts · lessons.ts · news.ts ·        │
│  badges.ts   +   localStorage (persistence)             │
├─────────────────────────────────────────────────────────┤
│  External (Trade screen only): Alpaca market data,      │
│  REST + WebSocket, called straight from the browser     │
└─────────────────────────────────────────────────────────┘
```

## 1. The market simulation engine (`src/lib/market.ts`)

The core technical idea of the project: **a fully client-side market that is deterministic
across sessions but feels live within one.**

- **Model**: Geometric Brownian Motion (GBM) — the standard stochastic model for asset prices
  (it underlies Black–Scholes). Each daily step multiplies the price by
  `exp((μ − σ²/2)·dt + σ·√dt·Z)` where `Z ~ N(0,1)`.
- **Determinism**: shocks come from a **mulberry32 PRNG seeded with an FNV-1a hash of the
  symbol** (`src/lib/rng.ts`). "AAPL" produces the same 5-year history on every device, every
  refresh. Without this, charts and the user's performance history would change every reload.
- **Backward generation**: histories are generated *in reverse* from a realistic present-day
  anchor price (`currentBase` in the asset catalog). Running GBM forward from a past price
  would end wherever randomness lands — NVDA might "today" cost $12 or $900. Running it
  backward guarantees today's price looks right while the past stays plausible.
- **Normal samples**: Box–Muller transform converts uniform PRNG output into the Gaussian
  shocks GBM requires.
- **Asset personality**: each asset carries `drift` (trend) and `volatility` (chop). ETFs use
  ~13–20% annual vol, mega-caps ~25–35%, crypto 60–110% — so DOGE *feels* different from VOO.
- **Live ticks**: a single `setInterval` (3s) applies small unseeded random moves to every
  quote. Live noise is intentionally *not* deterministic — markets should differ between
  sessions; only *history* must be stable.
- **Intraday (1D) series**: generated per-day-seeded, backward from the current price, so the
  1D chart always joins the live price seamlessly.

## 2. State management (Zustand stores)

Six small stores instead of one monolith — each with a single responsibility:

| Store | Owns | Persisted? |
| --- | --- | --- |
| `marketStore` | live quotes, the tick loop | no (rebuilt from sim each load) |
| `portfolioStore` | cash, holdings, **transaction log**, orders, alerts, watchlist, recurring plans, goals, settings | yes |
| `userStore` | onboarding, risk profile, XP/level, streak, badges, lessons, theme | yes |
| `toastStore` | ephemeral notifications | no |
| `liveFeedStore` | real-time quotes and 1-minute candles for the Trade screen, feed status | settings only (keys, watchlist) |
| `dayTradeStore` | the USD day-trading account: cash, positions, orders, executions | yes |

Zustand was chosen over Redux (less boilerplate for this scale) and Context (no re-render
storms — components subscribe to slices, e.g. one symbol's quote). The `persist` middleware
writes to localStorage, which is what makes the app feel like a real account with zero backend.

**Tick pipeline**: `marketStore` tick → new quotes → `portfolioStore.processTick(quotes)` →
limit orders whose trigger price crossed are filled, price alerts fire once → toasts notify.
So limit orders and alerts genuinely execute "live," not on page navigation.

**Catch-up pipeline**: on every app load, `processScheduledEvents()` replays anything that came
due while away: recurring buys execute at that day's simulated close, weekly round-ups sweep
in, monthly dividends pay (or DRIP). The app moves forward in time even when closed — like a
real brokerage.

## 3. Event sourcing: the transaction log is the truth

There is no stored "portfolio value history." Instead:

- Every cash/share movement is a `Transaction` appended to one log.
- Current holdings and cash are maintained incrementally for speed, but **any past state can
  be reconstructed** by replaying the log up to a timestamp (`stateAt()` in `analytics.ts`).
- The dashboard performance chart = for each day D: replay log to D, price the holdings at
  D's simulated close, add cash. Deterministic prices make this exact, not approximate.

This is the same pattern (event sourcing) real financial systems use, and it's the best
talking point in the codebase: **charts are derived, never stored, so they can never drift
out of sync with the data.**

## 4. Analytics (`src/lib/analytics.ts`)

Pure functions over (transactions, holdings, quotes):

- `portfolioDailySeries` / `portfolioIntradaySeries` — chart data (see above)
- `allocationByAsset` / `allocationBySector` — donut inputs
- `diversificationScore` — 0–100 heuristic: holding count (30 pts) + sector spread (25) +
  concentration via **Herfindahl index** of position weights (30) + ETF exposure bonus (15).
  Explicitly labeled a teaching tool, not a risk model.
- `projectGrowth` — future value of monthly contributions, powering the "Future You" calculator.

## 5. Strategy Lab backtester (`src/lib/backtest.ts`)

Replays a trading rule bar-by-bar over the simulator's daily history and scores it against
buy-and-hold. Four strategies: **buy & hold** (the benchmark), **DCA**, **trend following**
(hold while price > N-day SMA), and **EMA crossover** (fast EMA above slow EMA, with an optional
200-SMA trend filter). Both signal strategies can add an **ATR trailing stop**.

- **Indicators** (`src/lib/indicators.ts`): `sma`, `ema` (seeded with the SMA, `k = 2/(n+1)`),
  and `atr` with Wilder smoothing. Each returns an array the same length as the input with
  `NaN` during warm-up, so strategy code reads `fast[i] > slow[i]` with no index offsets.
  ATR is computed **close-to-close** because the simulator only produces closes.
- **Engine loop** (`runBacktest`), per bar: (1) fill yesterday's pending signal at today's
  close, (2) fill scheduled orders (buy-and-hold's first buy, DCA slices), (3) mark to market,
  (4) decide for tomorrow. Signals fill on the **next** bar, which rules out look-ahead bias.
- **Trailing stop**: Chandelier-style. The stop sits at `highest close since entry − k × ATR`
  and only ratchets up. After a stop-out, a latch blocks re-entry until the rule switches off
  and back on. Otherwise it would buy straight back in the next day.
- **Costs**: a % charged on every buy and sell, so strategies that trade a lot pay for it.
- **Metrics** (`computeMetrics`): total return, CAGR, max drawdown, annualized volatility,
  **Sharpe** (mean ÷ std of daily returns × √365, risk-free rate 0), win rate, trade count,
  time in market. The simulator's histories include weekends, so a year is 365 bars, not 252.
- **Warm-up**: indicators are computed over the full 5-year history, so a 1–4 year test starts
  with warmed-up averages. A 5-year test has no earlier data, so the UI warns about it.
- **Off the main thread**: `src/workers/backtest.worker.ts` runs the backtest and the
  leaderboard (5 strategy runs). `useBacktest` debounces slider input, tags each request with
  an increasing id and drops stale responses. It falls back to running synchronously if
  workers are unavailable. Because the engine is deterministic, the worker builds a copy of
  the price history identical to the main thread's.

## 6. Live trading (`src/lib/live/`, `src/pages/Trade.tsx`)

A desktop-broker-style day-trading screen with **real-time prices**, added on top of the
simulator rather than replacing it.

**Where prices come from** (`symbols.ts` → `sourceFor`):

| Symbol | Source | Why |
| --- | --- | --- |
| Crypto (BTC, ETH, SOL, DOGE) | Alpaca, always | Alpaca's crypto data needs no API key, so it's live even on the public demo |
| US stocks & ETFs | Alpaca if the user pasted keys, else the simulator | Stock data needs a (free) key; without one the screen still works |
| XEQT | Simulator | TSX-listed; Alpaca covers US markets only |
| Any other ticker | Alpaca only | Can be added to the watchlist once keys are connected |

Every quote is badged LIVE or SIMULATED, so the two are never confused.

**The feed** (`liveFeedStore.ts`) merges three paths into one quote + candle model:

1. **WebSocket** (`alpaca.ts` → `AlpacaStream`) when keys exist: authenticates, subscribes to
   trades, quotes and minute bars for the active symbols (watchlist + chart + positions +
   working orders, max 30), resubscribes as that set changes, and reconnects with exponential
   backoff. Errors that retrying can't fix (bad keys, the one-connection-per-account limit)
   stop the retries instead of hammering the server.
2. **REST polling** for crypto without keys: a snapshot every 2 seconds.
3. **The simulator** for everything else: it reads the existing 3-second ticker in
   `marketStore` and adds a synthetic bid/ask spread. Its chart is seeded from the
   simulator's intraday path, so it looks like a real session.

Busy symbols send many messages per second. Handlers write to module-level working copies,
and a **250 ms flush** pushes one batch to React state and hands each changed quote to the
order engine. That keeps rendering cheap without delaying fills noticeably.

**Candles** (`candles.ts`): one 1-minute series per symbol. Each trade extends the current
candle or opens the next; the exchange's official minute bar replaces our reconstruction when
it arrives; 5m/15m are derived by `aggregate`, so timeframes can't disagree. History comes
from Alpaca's bars endpoint (1 day for crypto, 4 days for stocks) and live candles are
appended after it.

**Order engine** (`orderEngine.ts`): pure functions over an immutable account, like the
backtester. It models a cash account at a discount broker:

- Market, limit, stop and stop-limit orders; DAY or GTC.
- **Fills use the quote**: buys pay the ask, sells get the bid. A round trip with no price
  move loses the spread, which is the first thing a new day trader learns.
- Limits fill when the quote reaches them, at the quote (price improvement included). Stops
  arm when the **last trade** crosses the stop, then act as market or limit orders.
- Working buy orders reserve cash and working sells reserve shares (buying power).
- Cash and shares are re-checked at fill time; an order that can no longer be covered is
  rejected.
- Long only. Stocks trade whole shares; crypto trades fractions.
- `tradableBook` (`quotes.ts`) guards against bad IEX quotes (missing, crossed, or wider than
  2%) by falling back to last ± 0.05% and marking the spread "est." in the UI.

**Market hours** (`marketHours.ts`): converts to New York time with `Intl` (DST handled),
then applies the regular session, pre/after-hours, a 2026–2027 holiday list and early closes.
Live stocks fill only 9:30–16:00 ET; market orders are refused while closed; DAY orders
belong to a session (one placed at 7 PM is for tomorrow) and expire at its close. Crypto and
simulated symbols trade around the clock.

**Scorecard** (`stats.ts`): every sell is a closed trade. Win rate, average win/loss, profit
factor, expectancy and daily P&L answer the question the screen exists for: "can I actually
day trade?"

## 7. Tests & CI

**Vitest** (`npm test`) covers every pure library with 84 tests:

- `rng.test.ts`: FNV-1a against published test vectors, PRNG replayability, Gaussian mean/std.
- `market.test.ts`: history length and spacing, ends exactly at the anchor price, identical
  path when regenerated in a fresh module, realized volatility within 10% of each asset's
  configured σ, plus a pinned snapshot that fails if the simulation math changes.
- `indicators.test.ts`: SMA/EMA/ATR against hand-computed values.
- `backtest.test.ts`: drawdown and Sharpe math, **no look-ahead** (entries fill on the bar
  after the crossover), stops exiting before the trend rule, the re-entry latch, DCA vs lump
  sum in rising and falling markets, costs, determinism, and a check of every strategy on every
  asset for sane metrics.
- `analytics.test.ts`: the event-sourced replay (with faked time), valuation, diversification
  ordering, and `projectGrowth` against the closed-form annuity formula.
- `live/orderEngine.test.ts`: bid/ask fills, price improvement, a round trip losing exactly
  the spread, weighted cost basis and realized P&L, commissions, stops arming on the last
  trade, a stop-limit gapping past its limit, time priority, buying power and share
  reservations, long-only rules, cancel and DAY expiry.
- `live/live.test.ts`: New York session phases across DST, weekends, holidays and early
  closes; DAY-order session dates; candle building, late trades, official-bar overrides and
  aggregation; Alpaca stream and snapshot parsing; the bad-quote fallback; source routing;
  the scorecard math.

Tests use hand-built price paths (`src/test/helpers.ts`) wherever possible, so expected values
can be worked out on paper. **GitHub Actions** (`.github/workflows/ci.yml`) runs `npm ci`,
`npm test` and `npm run build` (which type-checks) on every push to `main` and on every PR.

**Deployment**: Vercel's GitHub integration builds the same `npm run build` output (Vite
preset, `dist/`) and deploys `main` to production at
[stackd-phi.vercel.app](https://stackd-phi.vercel.app); pull requests get preview URLs. No
server config is needed because the app is static and uses `HashRouter`, so there are no
client-side routes for the host to rewrite.

## 8. UI layer

- **Mobile-first**: bottom tab bar under 640px (students live on phones), sidebar on desktop.
  One `Layout` component owns navigation plus app lifecycle (start ticker, record streak
  visit, run catch-up events, sync theme class, and start the live feed if day-trade orders
  are working so they can fill on any page). The Trade route widens the layout to 1600px.
- **Design system in Tailwind config**: `brand` (lime) + `ink` (deep indigo-black) palettes,
  Space Grotesk for display / Inter for body, reusable `.card` `.btn-*` `.chip-*` classes in
  `index.css`. Dark is the default; light mode works via a `dark` class toggle with a small
  set of override rules.
- **Charts**: Recharts for the two heavyweight charts (price area chart, allocation donut).
  List-row sparklines are **hand-rolled SVG** — 30 Recharts instances in a list would be
  wasteful; 30 `<path>` elements are free. The Trade screen's **candlestick chart** is also
  hand-rolled SVG (Recharts has no candlestick type): candles, volume pane, price axis,
  last-price tag, crosshair OHLC readout, and lines for your average cost and working orders.
- **Routing**: `HashRouter` so `dist/` works on any static host (GitHub Pages) without
  rewrite rules.

## 9. Data model (`src/types.ts`)

One file holds every domain shape: `Asset`, `Quote`, `Transaction`, `Holding`, `LimitOrder`,
`PriceAlert`, `RecurringPlan`, `Goal`, `Badge`, `Lesson`, `NewsItem`. TypeScript strict mode
is on; the union type `TxType` ensures the activity feed, filters, and ledger logic stay in
sync when a new transaction kind is added.

## 10. What a production version would change

Honest scope notes (good interview material):

- A small server holding one set of market-data keys, so users don't need their own Alpaca
  account; paid full-market (SIP) data instead of IEX-only quotes.
- Short selling, margin and the US pattern-day-trader rule on the Trade screen.
- A backend (auth, Postgres ledger, order-matching service) replacing localStorage.
- Decimal arithmetic (or integer cents) instead of floats for money.
- Dividends quarterly on real ex-dates (compressed to monthly here so learners see the loop).
- Component/E2E tests (React Testing Library, Playwright) on top of the existing unit suite.
- Backtester: real OHLC bars for a true ATR, walk-forward testing to measure overfitting, and
  position sizing by risk instead of all-in/all-out.
