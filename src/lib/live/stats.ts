import type { Execution } from './orderEngine';
import { nyTime } from './marketHours';

// ---------------------------------------------------------------------------
// The day-trading scorecard: "can I actually do this?"
//
// Every sell is one closed trade. Its realized P&L (after commissions) is a
// win or a loss. From those we compute the numbers traders use to judge a
// strategy:
//  • win rate       — share of closed trades that made money
//  • avg win / loss — how big the typical winner and loser are
//  • profit factor  — gross wins ÷ gross losses (above 1 = net profitable)
//  • expectancy     — average P&L per closed trade
// A high win rate means nothing if the losers are bigger than the winners,
// which is exactly the lesson this view is built to show.
// ---------------------------------------------------------------------------

export interface DayResult {
  /** New York date, YYYY-MM-DD. */
  day: string;
  net: number;
  closedTrades: number;
  wins: number;
  fills: number;
}

export interface Scorecard {
  net: number;
  closedTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;
  /** Infinity when there are wins and no losses; 0 when nothing closed. */
  profitFactor: number;
  expectancy: number;
  commissions: number;
  days: DayResult[];
  greenDays: number;
  redDays: number;
}

export function scorecard(executions: Execution[]): Scorecard {
  const byDay = new Map<string, DayResult>();
  let grossWin = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let commissions = 0;

  for (const e of executions) {
    const day = nyTime(e.ts).date;
    const d = byDay.get(day) ?? { day, net: 0, closedTrades: 0, wins: 0, fills: 0 };
    d.fills++;
    commissions += e.commission;
    // Buy commissions are folded into cost basis, so they show up in the
    // realized P&L of the sell that closes the position.
    if (e.side === 'sell') {
      d.closedTrades++;
      d.net += e.realizedPnl;
      if (e.realizedPnl > 0) {
        wins++;
        d.wins++;
        grossWin += e.realizedPnl;
      } else {
        losses++;
        grossLoss += -e.realizedPnl;
      }
    }
    byDay.set(day, d);
  }

  const closed = wins + losses;
  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  return {
    net: grossWin - grossLoss,
    closedTrades: closed,
    wins,
    losses,
    winRate: closed ? wins / closed : 0,
    avgWin: wins ? grossWin / wins : 0,
    avgLoss: losses ? grossLoss / losses : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    expectancy: closed ? (grossWin - grossLoss) / closed : 0,
    commissions,
    days,
    greenDays: days.filter((d) => d.closedTrades > 0 && d.net > 0).length,
    redDays: days.filter((d) => d.closedTrades > 0 && d.net <= 0).length,
  };
}
