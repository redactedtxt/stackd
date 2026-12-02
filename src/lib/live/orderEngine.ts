import type { OrderSide } from '../../types';

// ---------------------------------------------------------------------------
// The day-trading order engine. Pure functions over an immutable account,
// so every rule here is unit tested without React, stores or a network.
//
// It models a cash account at a discount broker:
//  • Order types: market, limit, stop, stop-limit.
//  • Time in force: DAY (expires at that session's close) or GTC.
//  • Fills use the quote, not the last trade: buys pay the ASK, sells get
//    the BID. Crossing the spread is a real cost for day traders, and
//    filling at the last trade price would hide it.
//  • Limit orders fill only when the quote reaches the limit, at the
//    quote's price (which can be better than the limit).
//  • Stop orders arm when the LAST TRADE touches the stop price, then
//    behave like a market (stop) or limit (stop-limit) order.
//  • Long only: you can sell what you own, but not short.
//  • Open buy orders reserve cash, and open sells reserve shares, so you
//    can't promise the same dollar or share to two orders.
// ---------------------------------------------------------------------------

export type OrderType = 'market' | 'limit' | 'stop' | 'stop_limit';
export type TimeInForce = 'day' | 'gtc';
export type OrderStatus = 'open' | 'filled' | 'cancelled' | 'expired' | 'rejected';

export interface TradeOrder {
  id: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  qty: number;
  limitPrice?: number;
  stopPrice?: number;
  tif: TimeInForce;
  status: OrderStatus;
  /** Stop orders: set once the stop price has been touched. */
  triggered: boolean;
  createdAt: number;
  /** NY date of the session a DAY order lives for (see sessionDateFor). */
  sessionDate: string;
  closedAt?: number;
  fillPrice?: number;
  /** Why it was rejected / expired, for the order blotter. */
  note?: string;
}

export interface Position {
  symbol: string;
  qty: number;
  /** Average cost per share, commissions included. */
  avgCost: number;
  openedAt: number;
}

export interface Execution {
  id: string;
  orderId: string;
  symbol: string;
  side: OrderSide;
  qty: number;
  price: number;
  commission: number;
  /** Profit or loss locked in by this fill (sells only; 0 for buys). */
  realizedPnl: number;
  ts: number;
}

export interface DayAccount {
  cash: number;
  positions: Position[];
  orders: TradeOrder[];
  executions: Execution[];
}

/** The top of the order book plus the last trade. */
export interface Book {
  bid: number;
  ask: number;
  last: number;
}

export interface MatchContext {
  /** Can this symbol trade right now? (Stocks: regular session only.) */
  canTrade: boolean;
  /** Flat commission per fill. */
  commission: number;
  now: number;
  newId: () => string;
}

export type OrderEvent =
  | { kind: 'filled'; order: TradeOrder; execution: Execution }
  | { kind: 'triggered'; order: TradeOrder }
  | { kind: 'rejected'; order: TradeOrder }
  | { kind: 'expired'; order: TradeOrder };

const EPS = 1e-9;

export const isStopType = (t: OrderType) => t === 'stop' || t === 'stop_limit';
export const isLimitType = (t: OrderType) => t === 'limit' || t === 'stop_limit';

/** What a marketable order pays right now: the ask to buy, the bid to sell. */
export function executablePrice(side: OrderSide, book: Book): number {
  const px = side === 'buy' ? book.ask : book.bid;
  return px > 0 ? px : book.last;
}

export function stopTouched(order: TradeOrder, book: Book): boolean {
  if (!order.stopPrice) return false;
  return order.side === 'buy' ? book.last >= order.stopPrice : book.last <= order.stopPrice;
}

/**
 * The price this order would fill at against `book`, or null if it
 * wouldn't fill. Assumes stop orders have already been triggered.
 */
export function fillPriceFor(order: TradeOrder, book: Book): number | null {
  const px = executablePrice(order.side, book);
  if (!(px > 0)) return null;
  if (!isLimitType(order.type)) return px;
  const limit = order.limitPrice!;
  if (order.side === 'buy') return px <= limit + EPS ? px : null;
  return px >= limit - EPS ? px : null;
}

/** Cash promised to open buy orders. */
export function reservedCash(orders: TradeOrder[]): number {
  let total = 0;
  for (const o of orders) {
    if (o.status !== 'open' || o.side !== 'buy') continue;
    total += o.qty * (o.limitPrice ?? o.stopPrice ?? 0);
  }
  return total;
}

/** Shares promised to open sell orders for one symbol. */
export function reservedShares(orders: TradeOrder[], symbol: string): number {
  let total = 0;
  for (const o of orders) {
    if (o.status === 'open' && o.side === 'sell' && o.symbol === symbol) total += o.qty;
  }
  return total;
}

export function buyingPower(account: DayAccount): number {
  return Math.max(0, account.cash - reservedCash(account.orders));
}

export function heldQty(account: DayAccount, symbol: string): number {
  return account.positions.find((p) => p.symbol === symbol)?.qty ?? 0;
}

/** Shares you could still put on a new sell order. */
export function sellableQty(account: DayAccount, symbol: string): number {
  return Math.max(0, heldQty(account, symbol) - reservedShares(account.orders, symbol));
}

export interface OrderDraft {
  symbol: string;
  side: OrderSide;
  type: OrderType;
  qty: number;
  limitPrice?: number;
  stopPrice?: number;
  tif: TimeInForce;
}

/** Worst-case price used to check buying power before the order is accepted. */
export function estimatePrice(draft: OrderDraft, book: Book): number {
  const px = executablePrice(draft.side, book);
  switch (draft.type) {
    case 'market':
      return px;
    case 'limit':
    case 'stop_limit':
      return draft.limitPrice ?? px;
    case 'stop':
      return Math.max(draft.stopPrice ?? 0, px);
  }
}

/** Returns an error message, or null if the order can be accepted. */
export function validateOrder(
  account: DayAccount,
  draft: OrderDraft,
  book: Book,
  opts: { canTrade: boolean; commission: number; fractional: boolean },
): string | null {
  if (!Number.isFinite(draft.qty) || draft.qty <= 0) return 'Enter a quantity above zero.';
  if (!opts.fractional && !Number.isInteger(draft.qty)) return 'Stocks trade in whole shares.';
  if (isLimitType(draft.type) && !(draft.limitPrice! > 0)) return 'Enter a limit price.';
  if (isStopType(draft.type) && !(draft.stopPrice! > 0)) return 'Enter a stop price.';
  if (draft.type === 'market' && !opts.canTrade) {
    return 'The market is closed. Use a limit or stop order and it will work when trading opens.';
  }
  if (!(book.last > 0)) return 'No price yet for this symbol.';

  if (draft.side === 'buy') {
    const needed = draft.qty * estimatePrice(draft, book) + opts.commission;
    const bp = buyingPower(account);
    if (needed > bp + EPS) {
      return `Not enough buying power: this order needs $${needed.toFixed(2)}, you have $${bp.toFixed(2)}.`;
    }
  } else {
    const can = sellableQty(account, draft.symbol);
    if (draft.qty > can + EPS) {
      return can > 0
        ? `You can sell up to ${+can.toFixed(6)} ${draft.symbol} (open sell orders included).`
        : `You don't own any ${draft.symbol} to sell. This account is long-only (no shorting).`;
    }
  }
  return null;
}

/** Apply one fill to cash and positions. */
export function applyFill(
  account: DayAccount,
  order: TradeOrder,
  price: number,
  ctx: MatchContext,
): { account: DayAccount; execution: Execution } {
  const { qty, symbol, side } = order;
  const commission = ctx.commission;
  const existing = account.positions.find((p) => p.symbol === symbol);
  let positions = account.positions;
  let cash = account.cash;
  let realizedPnl = 0;

  if (side === 'buy') {
    cash -= qty * price + commission;
    if (existing) {
      const cost = existing.avgCost * existing.qty + qty * price + commission;
      const newQty = existing.qty + qty;
      positions = positions.map((p) => (p.symbol === symbol ? { ...p, qty: newQty, avgCost: cost / newQty } : p));
    } else {
      positions = [...positions, { symbol, qty, avgCost: (qty * price + commission) / qty, openedAt: ctx.now }];
    }
  } else {
    const avg = existing?.avgCost ?? price;
    realizedPnl = (price - avg) * qty - commission;
    cash += qty * price - commission;
    const remaining = (existing?.qty ?? 0) - qty;
    positions =
      remaining <= EPS
        ? positions.filter((p) => p.symbol !== symbol)
        : positions.map((p) => (p.symbol === symbol ? { ...p, qty: remaining } : p));
  }

  const execution: Execution = {
    id: ctx.newId(),
    orderId: order.id,
    symbol,
    side,
    qty,
    price,
    commission,
    realizedPnl,
    ts: ctx.now,
  };
  const filled: TradeOrder = { ...order, status: 'filled', fillPrice: price, closedAt: ctx.now };
  return {
    account: {
      cash,
      positions,
      orders: account.orders.map((o) => (o.id === order.id ? filled : o)),
      executions: [execution, ...account.executions],
    },
    execution,
  };
}

function closeOrder(account: DayAccount, id: string, status: OrderStatus, now: number, note?: string) {
  let closed: TradeOrder | undefined;
  const orders = account.orders.map((o) => {
    if (o.id !== id) return o;
    closed = { ...o, status, closedAt: now, note };
    return closed;
  });
  return { account: { ...account, orders }, order: closed! };
}

/**
 * Check every open order for `symbol` against a fresh quote. Oldest orders
 * go first (time priority). Called on every quote update.
 */
export function matchOrders(
  account: DayAccount,
  symbol: string,
  book: Book,
  ctx: MatchContext,
): { account: DayAccount; events: OrderEvent[] } {
  const events: OrderEvent[] = [];
  if (!ctx.canTrade) return { account, events };
  const pending = account.orders
    .filter((o) => o.status === 'open' && o.symbol === symbol)
    .sort((a, b) => a.createdAt - b.createdAt);

  for (let order of pending) {
    if (isStopType(order.type) && !order.triggered) {
      if (!stopTouched(order, book)) continue;
      order = { ...order, triggered: true };
      account = { ...account, orders: account.orders.map((o) => (o.id === order.id ? order : o)) };
      events.push({ kind: 'triggered', order });
    }
    const price = fillPriceFor(order, book);
    if (price === null) continue;

    // Re-check resources at fill time: cash or shares may have been used
    // by other fills since this order was accepted.
    if (order.side === 'buy' && order.qty * price + ctx.commission > account.cash + EPS) {
      const r = closeOrder(account, order.id, 'rejected', ctx.now, 'Not enough cash when it filled');
      account = r.account;
      events.push({ kind: 'rejected', order: r.order });
      continue;
    }
    if (order.side === 'sell' && order.qty > heldQty(account, symbol) + EPS) {
      const r = closeOrder(account, order.id, 'rejected', ctx.now, 'Not enough shares when it filled');
      account = r.account;
      events.push({ kind: 'rejected', order: r.order });
      continue;
    }
    const r = applyFill(account, order, price, ctx);
    account = r.account;
    events.push({ kind: 'filled', order: account.orders.find((o) => o.id === order.id)!, execution: r.execution });
  }
  return { account, events };
}

export function cancelOrder(account: DayAccount, id: string, now: number): DayAccount {
  const o = account.orders.find((x) => x.id === id);
  if (!o || o.status !== 'open') return account;
  return closeOrder(account, id, 'cancelled', now).account;
}

/** Expire DAY orders whose session has ended. */
export function expireOrders(
  account: DayAccount,
  now: number,
  isExpired: (order: TradeOrder) => boolean,
): { account: DayAccount; events: OrderEvent[] } {
  const events: OrderEvent[] = [];
  for (const o of account.orders) {
    if (o.status !== 'open' || o.tif !== 'day' || !isExpired(o)) continue;
    const r = closeOrder(account, o.id, 'expired', now, 'Expired at the close');
    account = r.account;
    events.push({ kind: 'expired', order: r.order });
  }
  return { account, events };
}
