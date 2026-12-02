import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  cancelOrder as cancelOrderPure,
  expireOrders,
  matchOrders,
  validateOrder,
  type Book,
  type DayAccount,
  type OrderDraft,
  type OrderEvent,
  type TradeOrder,
} from '../lib/live/orderEngine';
import { sessionDateFor, sessionEnded } from '../lib/live/marketHours';
import { allowsFractional, isCrypto } from '../lib/live/symbols';
import { uid } from '../lib/rng';
import { fmtQty, fmtUsdPrice } from '../lib/format';
import { toast } from './toastStore';
import { useUserStore } from './userStore';

// ---------------------------------------------------------------------------
// The day-trading account. Deliberately SEPARATE from the main practice
// portfolio (portfolioStore): that account is in CAD, prices off the
// simulator, and its performance chart replays history against simulated
// closes. Mixing real-time USD fills into it would break all three.
//
// All the trading rules live in lib/live/orderEngine.ts as pure functions;
// this store just holds the account, persists it, and turns engine events
// into toasts.
// ---------------------------------------------------------------------------

export const DAY_STARTING_CASH = 25_000;
const MAX_CLOSED_ORDERS = 200;
const MAX_EXECUTIONS = 2000;

interface DayTradeState extends DayAccount {
  startingCash: number;
  /** Flat commission per fill, in USD. */
  commission: number;
  resetAt: number;

  submit: (draft: OrderDraft, book: Book, canTrade: boolean) => string | null;
  cancel: (id: string) => void;
  cancelAll: () => void;
  /** Called by the live feed on every quote update. */
  onQuote: (symbol: string, book: Book, canTrade: boolean) => void;
  /** Expire DAY orders whose session has ended. */
  expire: () => void;
  setCommission: (c: number) => void;
  reset: (startingCash: number) => void;
}

function trim(account: DayAccount): DayAccount {
  const open = account.orders.filter((o) => o.status === 'open');
  const closed = account.orders.filter((o) => o.status !== 'open').slice(0, MAX_CLOSED_ORDERS);
  return {
    ...account,
    orders: [...open, ...closed].sort((a, b) => b.createdAt - a.createdAt),
    executions: account.executions.slice(0, MAX_EXECUTIONS),
  };
}

function account(s: DayAccount): DayAccount {
  return { cash: s.cash, positions: s.positions, orders: s.orders, executions: s.executions };
}

const ctx = (commission: number, canTrade: boolean) => ({
  canTrade,
  commission,
  now: Date.now(),
  newId: uid,
});

function describe(o: TradeOrder): string {
  return `${o.side === 'buy' ? 'Buy' : 'Sell'} ${fmtQty(o.qty)} ${o.symbol}`;
}

function announce(events: OrderEvent[]) {
  for (const e of events) {
    if (e.kind === 'filled') {
      const verb = e.order.side === 'buy' ? 'Bought' : 'Sold';
      const pnl =
        e.order.side === 'sell'
          ? ` · ${e.execution.realizedPnl >= 0 ? '+' : '−'}${fmtUsdPrice(Math.abs(e.execution.realizedPnl))}`
          : '';
      toast('success', `${verb} ${fmtQty(e.order.qty)} ${e.order.symbol}`, `Filled @ ${fmtUsdPrice(e.execution.price)}${pnl}`);
      useUserStore.getState().addXp(5, 'Day trade filled');
    } else if (e.kind === 'triggered') {
      toast('info', `Stop triggered: ${describe(e.order)}`, `Stop ${fmtUsdPrice(e.order.stopPrice!)} was hit.`);
    } else if (e.kind === 'rejected') {
      toast('alert', `Order rejected: ${describe(e.order)}`, e.order.note);
    } else if (e.kind === 'expired') {
      toast('info', `Order expired: ${describe(e.order)}`, 'DAY orders end at the 4 PM ET close.');
    }
  }
}

const emptyAccount: DayAccount = { cash: DAY_STARTING_CASH, positions: [], orders: [], executions: [] };

export const useDayTradeStore = create<DayTradeState>()(
  persist(
    (set, get) => ({
      ...emptyAccount,
      startingCash: DAY_STARTING_CASH,
      commission: 0,
      resetAt: Date.now(),

      submit: (draft, book, canTrade) => {
        const s = get();
        const err = validateOrder(account(s), draft, book, {
          canTrade,
          commission: s.commission,
          fractional: allowsFractional(draft.symbol),
        });
        if (err) return err;

        const now = Date.now();
        const order: TradeOrder = {
          ...draft,
          id: uid(),
          status: 'open',
          triggered: false,
          createdAt: now,
          sessionDate: sessionDateFor(now),
        };
        const withOrder: DayAccount = { ...account(s), orders: [order, ...s.orders] };
        // Market orders (and limits that are already marketable) fill now.
        const r = matchOrders(withOrder, draft.symbol, book, ctx(s.commission, canTrade));
        set(trim(r.account));
        if (!r.events.some((e) => e.kind === 'filled' && e.order.id === order.id)) {
          toast('info', `Order working: ${describe(order)}`, 'It fills when the price reaches your terms.');
        }
        announce(r.events);
        return null;
      },

      cancel: (id) => set((s) => cancelOrderPure(account(s), id, Date.now())),

      cancelAll: () =>
        set((s) => {
          let a = account(s);
          for (const o of s.orders) if (o.status === 'open') a = cancelOrderPure(a, o.id, Date.now());
          return a;
        }),

      onQuote: (symbol, book, canTrade) => {
        const s = get();
        if (!s.orders.some((o) => o.status === 'open' && o.symbol === symbol)) return;
        const r = matchOrders(account(s), symbol, book, ctx(s.commission, canTrade));
        if (!r.events.length) return;
        set(trim(r.account));
        announce(r.events);
      },

      expire: () => {
        const s = get();
        const now = Date.now();
        // Crypto never closes, so its orders are always GTC.
        const r = expireOrders(account(s), now, (o) => !isCrypto(o.symbol) && sessionEnded(o.sessionDate, now));
        if (!r.events.length) return;
        set(r.account);
        announce(r.events);
      },

      setCommission: (c) => set({ commission: Math.max(0, c) }),

      reset: (startingCash) =>
        set({ ...emptyAccount, cash: startingCash, startingCash, resetAt: Date.now() }),
    }),
    { name: 'stackd-daytrade', version: 1 },
  ),
);
