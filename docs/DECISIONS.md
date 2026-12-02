# Design decisions

The "why" behind the choices — the answers to "why did you do it this way?" in an interview.

## Why a simulated market instead of a real market-data API?

1. **Zero friction for reviewers.** A recruiter clicking a portfolio link gets a working app
   instantly — no API keys, no rate limits, no CORS proxy, no dead demo when a free tier expires.
2. **It's more impressive, not less.** Wiring `fetch` to a quotes API is plumbing; building a
   deterministic GBM engine with seeded PRNGs, backward generation, and per-asset volatility
   profiles is actual engineering with math behind it.
3. **It fits the product.** The app *is* a paper-trading simulator for students — simulated
   prices are the honest framing, and every screen discloses it.

The simulator is still the default everywhere. Real data was added later for one job only,
practising day trading, where fake prices would make the practice meaningless (next section).

## Why add real prices for day trading, and only on the Trade screen?

Investing practice works fine on a simulator: the lessons (diversify, DCA, don't panic-sell)
don't depend on what NVDA did today. Day trading is different. The whole skill is reading
real intraday price action, so practising on a random walk would only teach you to predict
noise. So the Trade screen uses real prices, and the rest of the app keeps the simulator,
which still needs no setup and keeps its deterministic histories.

## Why Alpaca, with the user's own keys?

- **Browser-friendly**: its data API allows cross-origin requests (checked with a preflight
  before building), so the app stays a static site with no proxy.
- **Free real-time data** with a WebSocket stream, plus minute-bar history for the chart.
  (Finnhub's free tier streams prices but no longer includes candles.)
- **Crypto needs no key**, so the public demo has genuinely live BTC/ETH for every visitor.
- **Bring your own key** for stocks: a static site can't hide a shared key, so each user
  pastes their own free paper-account keys. They're stored only in that browser. Without
  keys, stocks fall back to the simulator and the screen still works.

## Why a separate day-trading account?

The main account is in CAD, priced by the simulator, and its performance chart rebuilds
history by replaying trades against simulated closes. Real-time USD fills would break all
three. A separate `dayTradeStore` (USD, resettable, its own scorecard) keeps both models
correct and matches how brokers separate account types.

## Why fill at the bid/ask instead of the last price?

Filling at the last trade makes every round trip free, which is exactly the wrong lesson for
day trading: the spread is a cost you pay on every trade, and it eats most beginners'
profits. Buys pay the ask and sells get the bid, so a buy and immediate sell shows a small
loss. Paper fills are still kinder than real ones (no queue, no market impact), and the
scorecard says so.

## Why long-only, whole shares, and no margin?

Shorting and margin add borrow rules, margin calls and the pattern-day-trader rule. Each is
real, but together they'd double the engine for a feature most students shouldn't start
with. Whole shares match how most brokers handle stock orders; crypto stays fractional.

## Why a hand-drawn candlestick chart?

Recharts has no candlestick type, and a trading chart needs things a general library makes
awkward: lines for your average cost and working orders, a price tag on the axis, and an OHLC
crosshair. About 200 lines of SVG does all of it with no new dependency.

## Why generate price history backward from today?

Forward GBM from a 2021 price ends wherever the random walk lands — "today's" AAPL could be
$40 or $900, which would destroy believability. Inverting the process (dividing out each daily
step, walking into the past) pins the present to a realistic anchor while producing an
equally-valid GBM path historically. Same math, right endpoint.

## Why must histories be deterministic?

The portfolio performance chart replays your transaction log against historical closes. If
history re-randomized each load, yesterday's portfolio value would change overnight — the one
thing a finance app can never do. Seeding per-symbol (FNV-1a hash → mulberry32) makes history
a pure function of the ticker.

## Why event sourcing (no stored portfolio history)?

Storing daily snapshots means sync bugs: miss one write and the chart lies forever. Deriving
value-over-time from (immutable log × deterministic prices) means the chart is always exactly
consistent with Activity. It also makes features free: refunds, resets, and "value on any past
day" all fall out of replay.

## Why Zustand over Redux / Context / React Query?

- Redux: boilerplate unjustified at this scale; no middleware needs beyond persistence.
- Bare Context: every quote tick would re-render the whole tree; Zustand selectors let one
  row subscribe to one symbol.
- React Query: built for server state; there is no server.
- Zustand: ~1KB, `persist` middleware gives localStorage accounts for free, stores are usable
  from non-React code (the tick loop, badge rules) via `getState()`.

## Why localStorage instead of a backend?

The deliverable is a front-end portfolio piece. A toy Express server would add deploy
complexity (two services to keep alive) while demonstrating less than the event-sourced,
persistence-versioned client. The ARCHITECTURE doc explicitly lists what a production backend
would change — knowing the boundary is the senior-engineer signal.

## Why dollar-based order entry instead of shares?

Fractional investing flipped the mental model: students think "I can spare $25," not "I want
0.109 shares." Wealthsimple, Robinhood, and Cash App all lead with dollars. Share quantity is
still shown live so the concept isn't hidden.

## Why compress dividends to monthly?

Real payers are mostly quarterly. In a learning simulator, a student who toggles DRIP should
*see* a dividend land within weeks, not wait 3 months. The compression is documented in code
and the yield is divided by 12, so annual amounts stay honest.

## Why HashRouter?

`BrowserRouter` needs server rewrite rules for deep links; GitHub Pages and plain static hosts
don't provide them. Hash routing makes the built `dist/` folder deployable anywhere with zero
config — matching the "must just work" requirement of a portfolio project.

## Why Recharts for big charts but raw SVG for sparklines?

Recharts earns its bundle weight on the interactive area chart (tooltip, gradients,
responsiveness) and donut. But 30 asset rows × a full charting library each is waste; a
30-point `<path>` computed in a `useMemo` costs microseconds. Right tool per surface.

## Why dark-first with a lime accent?

The audience. Every app GenZ actually uses (Spotify, Discord, Duolingo at night) defaults
dark; the lime-on-ink palette is high-energy without being unreadable, and gains/losses map
to lime/pink rather than the boomer green/red. Light mode exists and is one toggle away —
implemented as override rules so component code stays theme-agnostic.

## Why gamification (XP, streaks, badges)?

Not decoration — it's the retention mechanic of the products this audience already loves
(Duolingo streaks are cited in the lessons themselves). Badges intentionally reward *good
investor behavior* (diversifying, automating, learning), never volume of trading — an ethical
line real brokerages have been criticized for crossing.

## Why add a backtester to a student app?

The rest of the app teaches long-term investing. Strategy Lab lets students *test* the trading
"strategies" they see on TikTok instead of taking them on faith. On most assets, simple timing
rules trail buy-and-hold on return and sometimes win on risk. Students find that out
themselves, which makes the point better than a lesson could. The simulator was already
deterministic with 5 years of daily data, so the Lab needed no new data source.

## Why fill signals on the next bar?

A rule that decides on today's close can't also trade at today's close, because you only know
the close once the market has shut. Filling on the same bar is the most common backtesting bug
(**look-ahead bias**) and makes strategies look better than they are. Here, signals fill on
the next bar, and a unit test pins it. Scheduled orders (DCA, buy & hold's first buy) use no
price information, so they fill the same day.

## Why a close-to-close ATR?

Real ATR uses each bar's high and low. The simulator only generates closes, and adding fake
highs and lows would be invented data. Close-to-close ATR still measures what the stop needs,
a typical daily move, so a stop sits further away on DOGE than on VOO. The catch is that it
reads lower than true ATR, so a given multiple makes a tighter stop. The docs and tests say so.

## Why a Web Worker for backtests?

Every slider change runs 5 strategy simulations over up to 1,825 bars. That's milliseconds,
but it would run on the same thread as React rendering and the 3-second market ticker. The
worker keeps dragging smooth and shows a non-blocking pattern (debounced requests, ids that
drop stale responses) that scales if the engine gets heavier. Determinism means the worker
can rebuild price history itself instead of having it sent over.

## Why Vitest?

It reuses the Vite config and TypeScript setup with nothing extra (no Babel or ts-jest), runs
the 84-test suite in a couple of seconds, and has a Jest-compatible API. The tested code is pure,
so the tests run in plain Node with no DOM emulation.

## Known trade-offs (honest list)

- **Float money math**: fine for a simulator; real money needs integer cents or decimals.
- **Simulated prices tick 24/7, weekends included**: market-hours logic would complicate
  every history/chart function for little demo value. The Trade screen does follow real NYSE
  hours for live stocks, with a holiday list that runs to the end of 2027 and needs a yearly
  update.
- **IEX-only stock data**: Alpaca's free feed covers one exchange, so quotes can be wider than
  the full market and quiet stocks trade rarely. The order engine falls back to an estimated
  spread when the quote looks wrong, and the UI marks it.
- **Alpaca's crypto prices** come from Alpaca's own venue, which trades rarely, so the screen
  prices crypto at the bid/ask midpoint when the quote is fresher than the last trade.
- **Unit tests only**: the pure libraries are covered by Vitest and CI. React components
  have no tests yet; component and end-to-end tests are the next layer.
- **Backtester simplifications**: all-in/all-out sizing, close-only data (approximate ATR),
  and one asset at a time. These keep the focus on the rule itself. Portfolio-level
  backtests and walk-forward validation are on the roadmap.
- **Single account (TFSA-framed)**: multiple account types (RRSP/FHSA) would multiply UI
  complexity without adding a new concept; mentioned as roadmap instead.
