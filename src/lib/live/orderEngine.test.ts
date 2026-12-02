import { describe, expect, it } from 'vitest';
import {
  buyingPower,
  cancelOrder,
  expireOrders,
  fillPriceFor,
  matchOrders,
  sellableQty,
  validateOrder,
  type Book,
  type DayAccount,
  type MatchContext,
  type OrderDraft,
  type TradeOrder,
} from './orderEngine';

let n = 0;
const ctx = (over: Partial<MatchContext> = {}): MatchContext => ({
  canTrade: true,
  commission: 0,
  now: 1_000,
  newId: () => `id${++n}`,
  ...over,
});

const book = (bid: number, ask: number, last = (bid + ask) / 2): Book => ({ bid, ask, last });
const empty = (cash = 10_000): DayAccount => ({ cash, positions: [], orders: [], executions: [] });

function order(over: Partial<TradeOrder>): TradeOrder {
  return {
    id: `o${++n}`,
    symbol: 'AAPL',
    side: 'buy',
    type: 'market',
    qty: 10,
    tif: 'day',
    status: 'open',
    triggered: false,
    createdAt: n,
    sessionDate: '2026-12-02',
    ...over,
  };
}

function place(account: DayAccount, o: TradeOrder, b: Book, c = ctx()) {
  return matchOrders({ ...account, orders: [o, ...account.orders] }, o.symbol, b, c);
}

const opts = { canTrade: true, commission: 0, fractional: false };

describe('fill prices', () => {
  it('market orders cross the spread: buys pay the ask, sells get the bid', () => {
    expect(fillPriceFor(order({ side: 'buy' }), book(99.9, 100.1))).toBe(100.1);
    expect(fillPriceFor(order({ side: 'sell' }), book(99.9, 100.1))).toBe(99.9);
  });

  it('limit buys fill only when the ask reaches the limit, at the ask', () => {
    const o = order({ type: 'limit', limitPrice: 100 });
    expect(fillPriceFor(o, book(100.0, 100.2))).toBeNull();
    // Price improvement: ask dropped below the limit, so you pay less.
    expect(fillPriceFor(o, book(99.5, 99.7))).toBe(99.7);
  });

  it('limit sells fill only when the bid reaches the limit', () => {
    const o = order({ side: 'sell', type: 'limit', limitPrice: 105 });
    expect(fillPriceFor(o, book(104.9, 105.1))).toBeNull();
    expect(fillPriceFor(o, book(105.2, 105.4))).toBe(105.2);
  });
});

describe('matchOrders', () => {
  it('fills a market buy and opens a position at the ask', () => {
    const r = place(empty(), order({ qty: 10 }), book(99.9, 100.1));
    expect(r.events.map((e) => e.kind)).toEqual(['filled']);
    expect(r.account.cash).toBeCloseTo(10_000 - 1001);
    expect(r.account.positions).toEqual([{ symbol: 'AAPL', qty: 10, avgCost: 100.1, openedAt: 1_000 }]);
  });

  it('a round trip loses exactly the spread when the price does not move', () => {
    let a = place(empty(), order({ qty: 10 }), book(99.9, 100.1)).account;
    a = place(a, order({ side: 'sell', qty: 10 }), book(99.9, 100.1)).account;
    expect(a.positions).toEqual([]);
    expect(a.cash).toBeCloseTo(10_000 - 2); // 10 shares × $0.20 spread
    expect(a.executions[0].realizedPnl).toBeCloseTo(-2);
  });

  it('weights the average cost across buys and books realized P&L on sells', () => {
    let a = place(empty(), order({ qty: 10 }), book(99, 100)).account;
    a = place(a, order({ qty: 10 }), book(109, 110)).account;
    expect(a.positions[0].avgCost).toBeCloseTo(105);
    a = place(a, order({ side: 'sell', qty: 5 }), book(115, 116)).account;
    expect(a.positions[0].qty).toBe(15);
    expect(a.positions[0].avgCost).toBeCloseTo(105); // selling doesn't change cost basis
    expect(a.executions[0].realizedPnl).toBeCloseTo(50); // (115 − 105) × 5
  });

  it('includes commissions in cost basis and realized P&L', () => {
    const c = ctx({ commission: 5 });
    let a = place(empty(), order({ qty: 10 }), book(100, 100), c).account;
    expect(a.positions[0].avgCost).toBeCloseTo(100.5);
    a = place(a, order({ side: 'sell', qty: 10 }), book(100, 100), c).account;
    expect(a.executions[0].realizedPnl).toBeCloseTo(-10); // two $5 commissions
    expect(a.cash).toBeCloseTo(10_000 - 10);
  });

  it('leaves a non-marketable limit working, then fills it when price arrives', () => {
    const o = order({ type: 'limit', limitPrice: 95 });
    let r = place(empty(), o, book(99.9, 100.1));
    expect(r.events).toEqual([]);
    expect(r.account.orders[0].status).toBe('open');
    r = matchOrders(r.account, 'AAPL', book(94.8, 94.9), ctx());
    expect(r.events[0].kind).toBe('filled');
    expect(r.account.orders[0]).toMatchObject({ status: 'filled', fillPrice: 94.9 });
  });

  it('arms a sell stop on the last trade, then fills at the bid', () => {
    let a = place(empty(), order({ qty: 10 }), book(99.9, 100.1)).account;
    const stop = order({ side: 'sell', type: 'stop', stopPrice: 98, qty: 10 });
    let r = place(a, stop, book(98.5, 98.7, 98.6));
    expect(r.events).toEqual([]);
    // Last trade prints through the stop.
    r = matchOrders(r.account, 'AAPL', book(97.8, 98.0, 97.9), ctx());
    expect(r.events.map((e) => e.kind)).toEqual(['triggered', 'filled']);
    a = r.account;
    expect(a.positions).toEqual([]);
    expect(a.executions[0].price).toBe(97.8);
  });

  it('a stop-limit that triggers in a gap past its limit keeps working instead of filling', () => {
    let a = place(empty(), order({ qty: 10 }), book(99.9, 100.1)).account;
    const sl = order({ side: 'sell', type: 'stop_limit', stopPrice: 98, limitPrice: 97.5, qty: 10 });
    const r = place(a, sl, book(96.0, 96.2, 96.1)); // gapped down through both
    expect(r.events.map((e) => e.kind)).toEqual(['triggered']);
    a = r.account;
    expect(a.orders.find((o) => o.id === sl.id)).toMatchObject({ status: 'open', triggered: true });
    expect(a.positions[0].qty).toBe(10); // still holding: the risk of stop-limits
  });

  it('does nothing while the market is closed', () => {
    const r = place(empty(), order({ type: 'limit', limitPrice: 200 }), book(99, 100), ctx({ canTrade: false }));
    expect(r.events).toEqual([]);
  });

  it('fills older orders first and rejects ones the cash can no longer cover', () => {
    const first = order({ type: 'limit', limitPrice: 100, qty: 60, createdAt: 1 });
    const second = order({ type: 'limit', limitPrice: 100, qty: 60, createdAt: 2 });
    const a: DayAccount = { ...empty(10_000), orders: [second, first] };
    const r = matchOrders(a, 'AAPL', book(99, 99.5), ctx());
    expect(r.events.map((e) => [e.kind, e.order.id])).toEqual([
      ['filled', first.id],
      ['rejected', second.id],
    ]);
  });
});

describe('validateOrder', () => {
  const draft = (over: Partial<OrderDraft>): OrderDraft => ({
    symbol: 'AAPL',
    side: 'buy',
    type: 'market',
    qty: 10,
    tif: 'day',
    ...over,
  });

  it('accepts a normal order', () => {
    expect(validateOrder(empty(), draft({}), book(99, 100), opts)).toBeNull();
  });

  it('requires whole shares for stocks but allows fractions for crypto', () => {
    expect(validateOrder(empty(), draft({ qty: 1.5 }), book(99, 100), opts)).toMatch(/whole shares/);
    expect(validateOrder(empty(), draft({ qty: 0.01 }), book(99, 100), { ...opts, fractional: true })).toBeNull();
  });

  it('rejects market orders while the market is closed, but not limit orders', () => {
    expect(validateOrder(empty(), draft({}), book(99, 100), { ...opts, canTrade: false })).toMatch(/closed/);
    expect(
      validateOrder(empty(), draft({ type: 'limit', limitPrice: 99 }), book(99, 100), { ...opts, canTrade: false }),
    ).toBeNull();
  });

  it('checks buying power, counting cash reserved by working buy orders', () => {
    const working = order({ type: 'limit', limitPrice: 90, qty: 100 }); // reserves $9,000
    const a: DayAccount = { ...empty(10_000), orders: [working] };
    expect(buyingPower(a)).toBe(1_000);
    expect(validateOrder(a, draft({ qty: 11 }), book(99, 100), opts)).toMatch(/buying power/);
    expect(validateOrder(a, draft({ qty: 10 }), book(99, 100), opts)).toBeNull();
  });

  it('prices a buy-stop at the stop when that is above the ask', () => {
    const d = draft({ type: 'stop', stopPrice: 200, qty: 60 });
    expect(validateOrder(empty(10_000), d, book(99, 100), opts)).toMatch(/buying power/);
  });

  it('is long-only: no selling shares you do not have, or already promised', () => {
    expect(validateOrder(empty(), draft({ side: 'sell' }), book(99, 100), opts)).toMatch(/no shorting/);
    let a = place(empty(), order({ qty: 10 }), book(99, 100)).account;
    a = { ...a, orders: [order({ side: 'sell', type: 'limit', limitPrice: 120, qty: 6 }), ...a.orders] };
    expect(sellableQty(a, 'AAPL')).toBe(4);
    expect(validateOrder(a, draft({ side: 'sell', qty: 5 }), book(99, 100), opts)).toMatch(/up to 4/);
  });

  it('requires the prices each order type needs', () => {
    expect(validateOrder(empty(), draft({ type: 'limit' }), book(99, 100), opts)).toMatch(/limit price/);
    expect(validateOrder(empty(), draft({ type: 'stop_limit', limitPrice: 1 }), book(99, 100), opts)).toMatch(/stop price/);
  });
});

describe('order lifecycle', () => {
  it('cancels only open orders', () => {
    const o = order({ type: 'limit', limitPrice: 50 });
    const a = cancelOrder({ ...empty(), orders: [o] }, o.id, 5);
    expect(a.orders[0]).toMatchObject({ status: 'cancelled', closedAt: 5 });
    expect(cancelOrder(a, o.id, 6)).toBe(a);
  });

  it('expires DAY orders but keeps GTC orders', () => {
    const day = order({ type: 'limit', limitPrice: 50, tif: 'day' });
    const gtc = order({ type: 'limit', limitPrice: 50, tif: 'gtc' });
    const r = expireOrders({ ...empty(), orders: [day, gtc] }, 9, () => true);
    expect(r.events.map((e) => e.order.id)).toEqual([day.id]);
    expect(r.account.orders.map((o) => o.status)).toEqual(['expired', 'open']);
  });
});
