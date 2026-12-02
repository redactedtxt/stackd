import { useMemo, useState } from 'react';
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import type { OrderSide } from '../../types';
import type { LiveQuote } from '../../lib/live/quotes';
import { scorecard } from '../../lib/live/stats';
import { nyTime } from '../../lib/live/marketHours';
import { fmtNum, fmtPct, fmtQty, fmtSignedUsd, fmtTime, fmtUsd } from '../../lib/format';
import { DAY_STARTING_CASH, useDayTradeStore } from '../../stores/dayTradeStore';

// ---------------------------------------------------------------------------
// The bottom panel of the trade screen: positions, orders, today's fills,
// and the scorecard that answers "am I actually any good at this?"
// ---------------------------------------------------------------------------

type Tab = 'positions' | 'orders' | 'executions' | 'scorecard';

interface Props {
  quotes: Record<string, LiveQuote>;
  onSelect: (symbol: string) => void;
  onClose: (symbol: string, side: OrderSide, qty: number) => void;
}

const TYPE_LABEL = { market: 'Market', limit: 'Limit', stop: 'Stop', stop_limit: 'Stop limit' } as const;

const th = 'px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-ink-500';
const td = 'px-3 py-2 tabular-nums';
const pnlClass = (n: number) => (n > 0 ? 'gain' : n < 0 ? 'loss-text' : 'text-ink-400');

export function Blotter({ quotes, onSelect, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('positions');
  const acct = useDayTradeStore();
  const today = nyTime(Date.now()).date;
  const openOrders = acct.orders.filter((o) => o.status === 'open');
  const todaysFills = acct.executions.filter((e) => nyTime(e.ts).date === today);

  const tabs: { id: Tab; label: string }[] = [
    { id: 'positions', label: `Positions (${acct.positions.length})` },
    { id: 'orders', label: `Orders (${openOrders.length})` },
    { id: 'executions', label: `Executions (${todaysFills.length})` },
    { id: 'scorecard', label: 'Scorecard' },
  ];

  return (
    <div className="card !p-0">
      <div className="flex gap-1 overflow-x-auto border-b border-ink-800 px-2 pt-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`whitespace-nowrap rounded-t-lg px-3 py-2 text-xs font-semibold transition-colors ${
              tab === t.id ? 'border-b-2 border-brand-500 text-brand-400' : 'text-ink-400 hover:text-ink-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="overflow-x-auto">
        {tab === 'positions' && (
          <Positions quotes={quotes} onSelect={onSelect} onClose={onClose} />
        )}

        {tab === 'orders' && (
          <table className="w-full text-xs">
            <thead>
              <tr>
                <th className={th}>Placed</th>
                <th className={th}>Symbol</th>
                <th className={th}>Side</th>
                <th className={th}>Type</th>
                <th className={th}>Qty</th>
                <th className={th}>Stop</th>
                <th className={th}>Limit</th>
                <th className={th}>TIF</th>
                <th className={th}>Status</th>
                <th className={th}>
                  {openOrders.length > 1 && (
                    <button className="text-loss hover:underline" onClick={acct.cancelAll}>
                      Cancel all
                    </button>
                  )}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-800">
              {acct.orders.slice(0, 40).map((o) => (
                <tr key={o.id} className={o.status === 'open' ? '' : 'opacity-60'}>
                  <td className={td}>{fmtTime(o.createdAt)}</td>
                  <td className={td}>
                    <button className="font-semibold hover:underline" onClick={() => onSelect(o.symbol)}>
                      {o.symbol}
                    </button>
                  </td>
                  <td className={`${td} font-semibold ${o.side === 'buy' ? 'gain' : 'loss-text'}`}>{o.side.toUpperCase()}</td>
                  <td className={td}>
                    {TYPE_LABEL[o.type]}
                    {o.triggered && o.status === 'open' ? ' (triggered)' : ''}
                  </td>
                  <td className={td}>{fmtQty(o.qty)}</td>
                  <td className={td}>{o.stopPrice ? fmtNum(o.stopPrice) : '—'}</td>
                  <td className={td}>{o.limitPrice ? fmtNum(o.limitPrice) : '—'}</td>
                  <td className={td}>{o.tif.toUpperCase()}</td>
                  <td className={td} title={o.note}>
                    {o.status === 'filled' ? `Filled @ ${fmtNum(o.fillPrice!)}` : o.status[0].toUpperCase() + o.status.slice(1)}
                  </td>
                  <td className={td}>
                    {o.status === 'open' && (
                      <button className="text-loss hover:underline" onClick={() => acct.cancel(o.id)}>
                        Cancel
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'orders' && !acct.orders.length && <Empty text="No orders yet. Use the ticket to place one." />}

        {tab === 'executions' && (
          <table className="w-full text-xs">
            <thead>
              <tr>
                <th className={th}>Time</th>
                <th className={th}>Symbol</th>
                <th className={th}>Side</th>
                <th className={th}>Qty</th>
                <th className={th}>Price</th>
                <th className={th}>Value</th>
                <th className={th}>Commission</th>
                <th className={th}>Realized P&amp;L</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-800">
              {todaysFills.map((e) => (
                <tr key={e.id}>
                  <td className={td}>{fmtTime(e.ts)}</td>
                  <td className={`${td} font-semibold`}>{e.symbol}</td>
                  <td className={`${td} font-semibold ${e.side === 'buy' ? 'gain' : 'loss-text'}`}>{e.side.toUpperCase()}</td>
                  <td className={td}>{fmtQty(e.qty)}</td>
                  <td className={td}>{fmtNum(e.price)}</td>
                  <td className={td}>{fmtUsd(e.qty * e.price)}</td>
                  <td className={td}>{fmtUsd(e.commission)}</td>
                  <td className={`${td} ${e.side === 'sell' ? pnlClass(e.realizedPnl) : 'text-ink-500'}`}>
                    {e.side === 'sell' ? fmtSignedUsd(e.realizedPnl) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'executions' && !todaysFills.length && <Empty text="No fills today (New York time)." />}

        {tab === 'scorecard' && <Scorecard />}
      </div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="px-4 py-8 text-center text-sm text-ink-500">{text}</p>;
}

function Positions({ quotes, onSelect, onClose }: Props) {
  const acct = useDayTradeStore();
  if (!acct.positions.length) return <Empty text="No open positions." />;
  return (
    <table className="w-full text-xs">
      <thead>
        <tr>
          <th className={th}>Symbol</th>
          <th className={th}>Qty</th>
          <th className={th}>Avg cost</th>
          <th className={th}>Last</th>
          <th className={th}>Mkt value</th>
          <th className={th}>Open P&amp;L</th>
          <th className={th}>%</th>
          <th className={th} />
        </tr>
      </thead>
      <tbody className="divide-y divide-ink-800">
        {acct.positions.map((p) => {
          const last = quotes[p.symbol]?.last ?? p.avgCost;
          const pnl = (last - p.avgCost) * p.qty;
          return (
            <tr key={p.symbol}>
              <td className={td}>
                <button className="font-semibold hover:underline" onClick={() => onSelect(p.symbol)}>
                  {p.symbol}
                </button>
              </td>
              <td className={td}>{fmtQty(+p.qty.toFixed(6))}</td>
              <td className={td}>{fmtNum(p.avgCost)}</td>
              <td className={td}>{fmtNum(last)}</td>
              <td className={td}>{fmtUsd(last * p.qty)}</td>
              <td className={`${td} font-semibold ${pnlClass(pnl)}`}>{fmtSignedUsd(pnl)}</td>
              <td className={`${td} ${pnlClass(pnl)}`}>{fmtPct(((last - p.avgCost) / p.avgCost) * 100)}</td>
              <td className={td}>
                <button
                  className="rounded-md bg-ink-800 px-2 py-1 font-semibold hover:bg-ink-700"
                  onClick={() => onClose(p.symbol, 'sell', +p.qty.toFixed(6))}
                >
                  Close
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Scorecard() {
  const acct = useDayTradeStore();
  const [resetTo, setResetTo] = useState(String(acct.startingCash || DAY_STARTING_CASH));
  const [confirming, setConfirming] = useState(false);
  const s = useMemo(() => scorecard(acct.executions), [acct.executions]);
  const pf = s.profitFactor === Infinity ? '∞' : s.profitFactor.toFixed(2);

  const tiles = [
    { label: 'Net realized P&L', value: fmtSignedUsd(s.net), tone: pnlClass(s.net) },
    { label: 'Closed trades', value: String(s.closedTrades) },
    { label: 'Win rate', value: s.closedTrades ? `${Math.round(s.winRate * 100)}%` : '—' },
    { label: 'Avg win / avg loss', value: s.closedTrades ? `${fmtUsd(s.avgWin)} / ${fmtUsd(s.avgLoss)}` : '—' },
    { label: 'Profit factor', value: s.closedTrades ? pf : '—', hint: 'Gross wins ÷ gross losses. Above 1 means net profitable.' },
    { label: 'Expectancy', value: s.closedTrades ? fmtSignedUsd(s.expectancy) : '—', hint: 'Average P&L per closed trade.' },
    { label: 'Green / red days', value: `${s.greenDays} / ${s.redDays}` },
    { label: 'Commissions paid', value: fmtUsd(s.commissions) },
  ];

  return (
    <div className="space-y-4 p-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-xl bg-ink-800/50 p-3" title={t.hint}>
            <p className="text-[11px] text-ink-400">{t.label}</p>
            <p className={`mt-1 font-display text-base font-bold tabular-nums ${t.tone ?? ''}`}>{t.value}</p>
          </div>
        ))}
      </div>

      {s.days.length > 0 && (
        <div>
          <p className="section-title mb-2">Daily P&amp;L</p>
          <div className="h-36">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={s.days} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
                <XAxis dataKey="day" tick={{ fontSize: 10, fill: '#7783ae' }} tickFormatter={(d: string) => d.slice(5)} axisLine={false} tickLine={false} />
                <Tooltip
                  cursor={{ fill: 'rgba(119,131,174,0.1)' }}
                  contentStyle={{ background: '#15182b', border: '1px solid #242945', borderRadius: 12, fontSize: 12 }}
                  formatter={(v: number) => [fmtSignedUsd(v), 'P&L']}
                />
                <Bar dataKey="net" radius={[3, 3, 0, 0]}>
                  {s.days.map((d) => (
                    <Cell key={d.day} fill={d.net >= 0 ? '#8ceb1f' : '#ff5c7a'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <p className="rounded-xl bg-ink-800/50 p-3 text-xs leading-relaxed text-ink-400">
        <b className="text-ink-200">Read this before trusting the numbers.</b> Paper fills are kinder than real ones:
        your orders never move the price, never wait in a queue behind other orders, and always get filled when the
        quote touches your limit. Real results are usually worse. A useful test is whether your profit factor stays
        above 1 across 20+ trading days, not one good afternoon.
      </p>

      <div className="flex flex-wrap items-end gap-3 border-t border-ink-800 pt-4">
        <label className="block">
          <span className="text-[11px] text-ink-400">Commission per fill (USD)</span>
          <input
            className="input mt-1 !w-28 !rounded-lg !py-1.5"
            inputMode="decimal"
            defaultValue={acct.commission}
            onBlur={(e) => acct.setCommission(Number(e.target.value) || 0)}
          />
        </label>
        <label className="block">
          <span className="text-[11px] text-ink-400">Starting cash (USD)</span>
          <input
            className="input mt-1 !w-32 !rounded-lg !py-1.5"
            inputMode="numeric"
            value={resetTo}
            onChange={(e) => setResetTo(e.target.value)}
          />
        </label>
        {confirming ? (
          <div className="flex gap-2">
            <button
              className="btn-danger !py-1.5"
              onClick={() => {
                acct.reset(Math.max(100, Number(resetTo) || DAY_STARTING_CASH));
                setConfirming(false);
              }}
            >
              Erase trades and reset
            </button>
            <button className="btn-ghost !py-1.5" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </div>
        ) : (
          <button className="btn-ghost !py-1.5" onClick={() => setConfirming(true)}>
            Reset account
          </button>
        )}
      </div>
    </div>
  );
}
