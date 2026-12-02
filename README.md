# 📊 Stackd — investing for students

> **Learn the market, build the bag.** A Wealthsimple-inspired investment app built for GenZ
> students: trade a curated universe of stocks, ETFs, and crypto with $10,000 of practice money,
> live simulated prices, a day-trading screen with **real-time prices**, and a financial-literacy
> Learn hub — no backend, no real risk.

**▶ Live demo: [stackd-phi.vercel.app](https://stackd-phi.vercel.app)**

![stack](https://img.shields.io/badge/React_18-TypeScript-blue) ![build](https://img.shields.io/badge/build-Vite_5-yellowgreen) ![style](https://img.shields.io/badge/styling-Tailwind_CSS-38bdf8) ![state](https://img.shields.io/badge/state-Zustand-8a5cf6) [![CI](https://github.com/redactedtxt/stackd/actions/workflows/ci.yml/badge.svg)](https://github.com/redactedtxt/stackd/actions/workflows/ci.yml)

## What it does

Stackd is a **paper-trading simulator** with the feature depth of a real retail brokerage app:

| Tier | Features |
| --- | --- |
| **Basic** | Onboarding with a risk-tolerance quiz · portfolio dashboard with live value & performance chart (1D–5Y) · buy/sell with **fractional shares** · watchlist · asset pages with charts, 52-week stats & news · full transaction history · deposits |
| **Intermediate** | **Limit orders** that fill on live ticks · **price alerts** · **recurring auto-invest** (dollar-cost averaging that catches up while you're away) · **dividends** with **DRIP** auto-reinvest · **round-ups** (spare-change sweeps into an ETF) · allocation donuts by holding & sector · light/dark theme |
| **Advanced** | Deterministic **GBM market simulation engine** (5-year price histories generated backward from realistic anchors) · **event-sourced performance chart** (portfolio value on any past day is reconstructed by replaying the transaction log) · **diversification score** heuristic · **Strategy Lab backtester** (buy & hold, DCA, trend following, EMA crossover with ATR trailing stops; Sharpe, drawdown, CAGR, win rate; no look-ahead bias; runs in a Web Worker) · **Day Trade screen** with real-time Alpaca data over WebSocket (candlestick chart, market / limit / stop / stop-limit orders filled at the bid/ask, NYSE hours, positions & P&L, a day-trading scorecard) · compound-growth "Future You" calculator · gamification (XP, levels, streaks, 10 badges) · 12-lesson Learn hub with quizzes |

The GenZ-student positioning is deliberate and runs through everything: the asset universe
(Spotify, Duolingo, Roblox, Chipotle…, each with a "why students care" blurb), a "Student Life 🎒"
discover shelf, TFSA framing, casual copy, Duolingo-style streaks, and a dark-first neon aesthetic.

## Run it

```bash
npm install
npm run dev      # → http://localhost:5173
npm test         # 84 Vitest unit tests (simulation, indicators, backtester, analytics, order engine, live data)
npm run build    # type-checks & produces dist/ (deployable to any static host)
```

No environment variables, no accounts, no API keys required. Everything persists to
`localStorage`. Crypto on the Trade screen is live out of the box; for real-time **stock**
prices, paste free [Alpaca](https://alpaca.markets) paper-trading keys into the Trade screen's
Data panel (they're stored only in your browser).

**Deployment:** hosted on Vercel, connected to this GitHub repo. Every push to `main` deploys
to production, and every pull request gets its own preview URL. GitHub Actions runs the tests
and the build on the same pushes and PRs.

## How it works (30-second version)

1. **Market engine** ([src/lib/market.ts](src/lib/market.ts)) — every asset gets a deterministic
   5-year daily price history from seeded Geometric Brownian Motion, generated *backward* from a
   realistic present-day price. During a session, prices tick every 3 seconds.
2. **Ledger** ([src/stores/portfolioStore.ts](src/stores/portfolioStore.ts)) — a single
   transaction log is the source of truth. Trades, limit-order fills, dividends, round-ups and
   recurring buys all append to it.
3. **Analytics** ([src/lib/analytics.ts](src/lib/analytics.ts)) — the performance chart replays
   that log against historical closes to reconstruct portfolio value on any past day
   (event sourcing, the same idea real brokerages use).
4. **Strategy Lab** ([src/lib/backtest.ts](src/lib/backtest.ts)) — replays trading rules
   bar-by-bar over the same histories, filling signals on the next bar (no look-ahead), and
   scores them against buy-and-hold. Runs in a Web Worker so sliders stay smooth.
5. **Day Trade** ([src/lib/live/](src/lib/live/)) — real-time quotes from Alpaca (WebSocket
   when you've added keys, REST polling for keyless crypto, the simulator as a fallback) feed a
   candlestick chart and a pure order engine that fills at the bid/ask and follows NYSE hours.
6. **UI** — React + Tailwind, mobile-first with a bottom tab bar, sidebar on desktop.

Full details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ·
feature-by-feature walkthrough: [docs/FEATURES.md](docs/FEATURES.md) ·
why each decision was made: [docs/DECISIONS.md](docs/DECISIONS.md)

## Tech stack

- **React 18 + TypeScript (strict)** — Vite 5 build
- **Zustand** with `persist` middleware — global state + localStorage persistence
- **React Router 6** (hash routing so static hosting "just works")
- **Tailwind CSS 3** — custom design system (brand lime + ink palette, Space Grotesk / Inter)
- **Recharts** — area, line & donut charts; hand-rolled SVG sparklines for list rows
- **Web Worker** — backtests run off the main thread
- **Alpaca market data** — REST + WebSocket, called straight from the browser (no proxy)
- **Vitest** + **GitHub Actions** — unit tests and a test + build check on every push and PR

## Screens

Onboarding (risk quiz) → Home (portfolio) → Discover (search, movers, news) → Asset detail
(chart, stats, trade, alerts, auto-invest) → Day Trade (live chart, order ticket, blotter, scorecard) → Activity (ledger) → Learn (lessons + quizzes) →
Insights (allocation, diversification, projections) → Strategy Lab (backtests) → Profile (badges, goals, settings).

## Disclaimers

Prices are **simulated** everywhere except the Day Trade screen, which shows real market data
where it's badged LIVE. News headlines and fundamentals are simulated. Every trade is paper
money. This is an educational portfolio project — not a brokerage, not financial advice.
