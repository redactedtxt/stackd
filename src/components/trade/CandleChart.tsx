import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Candle } from '../../lib/live/candles';
import { fmtCompact, fmtNum } from '../../lib/format';

// ---------------------------------------------------------------------------
// Candlestick chart with a volume pane, hand-drawn in SVG. Recharts (used
// elsewhere in the app) has no candlestick type, and a day-trading chart
// needs things a generic library makes awkward: price lines for your
// average cost and working orders, a last-price tag on the axis, and a
// crosshair readout of open/high/low/close.
// ---------------------------------------------------------------------------

export interface PriceLine {
  price: number;
  label: string;
  color: string;
  dashed?: boolean;
}

interface Props {
  candles: Candle[];
  height?: number;
  lines?: PriceLine[];
  /** Bucket size in minutes, for axis labels. */
  minutes: number;
}

const UP = '#8ceb1f';
const DOWN = '#ff5c7a';
const AXIS_W = 64;
const TIME_H = 20;
const STEP = 8; // px per candle, including the gap

function niceStep(range: number, count: number): number {
  const raw = range / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

function timeLabel(t: number, minutes: number, spansDays: boolean): string {
  const d = new Date(t);
  const hm = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (spansDays && (minutes >= 15 || (d.getHours() === 0 && d.getMinutes() === 0))) {
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + hm;
  }
  return hm;
}

export function CandleChart({ candles, height = 380, lines = [], minutes }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(240, entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const plotW = width - AXIS_W;
  const priceH = Math.round((height - TIME_H) * 0.8);
  const volTop = priceH + 6;
  const volH = height - TIME_H - volTop;

  const view = useMemo(() => {
    const count = Math.max(10, Math.floor(plotW / STEP));
    const visible = candles.slice(-count);
    if (!visible.length) return null;
    let lo = Math.min(...visible.map((c) => c.l));
    let hi = Math.max(...visible.map((c) => c.h));
    if (hi === lo) {
      hi *= 1.001;
      lo *= 0.999;
    }
    const pad = (hi - lo) * 0.08;
    lo -= pad;
    hi += pad;
    const maxVol = Math.max(1, ...visible.map((c) => c.v));
    const step = niceStep(hi - lo, 5);
    const ticks: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
    const spansDays = new Date(visible[0].t).toDateString() !== new Date(visible[visible.length - 1].t).toDateString();
    // Right-align: the newest candle sits against the price axis.
    const offset = plotW - visible.length * STEP;
    return { visible, lo, hi, maxVol, ticks, spansDays, offset };
  }, [candles, plotW]);

  if (!view) {
    return (
      <div ref={ref} style={{ height }} className="grid place-items-center text-sm text-ink-500">
        Waiting for prices…
      </div>
    );
  }

  const { visible, lo, hi, maxVol, ticks, spansDays, offset } = view;
  const y = (p: number) => ((hi - p) / (hi - lo)) * priceH;
  const xOf = (i: number) => offset + i * STEP + STEP / 2;
  const shown = hover !== null ? visible[hover] : visible[visible.length - 1];
  const last = visible[visible.length - 1];
  const labelEvery = Math.max(1, Math.round(90 / STEP));

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientX - rect.left - offset) / STEP);
    setHover(i >= 0 && i < visible.length ? i : null);
  };

  return (
    <div ref={ref} className="relative select-none">
      {/* OHLC readout */}
      <div className="pointer-events-none absolute left-1 top-0 z-10 flex flex-wrap gap-x-3 text-[11px] tabular-nums text-ink-400">
        <span>{timeLabel(shown.t, minutes, true)}</span>
        <span>O <b className="font-medium text-ink-200">{fmtNum(shown.o)}</b></span>
        <span>H <b className="font-medium text-ink-200">{fmtNum(shown.h)}</b></span>
        <span>L <b className="font-medium text-ink-200">{fmtNum(shown.l)}</b></span>
        <span>
          C <b className={`font-medium ${shown.c >= shown.o ? 'gain' : 'loss-text'}`}>{fmtNum(shown.c)}</b>
        </span>
        <span>
          Vol <b className="font-medium text-ink-200">{shown.v < 100 ? +shown.v.toFixed(3) : fmtCompact(shown.v)}</b>
        </span>
      </div>

      <svg
        width={width}
        height={height}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
        className="block"
        role="img"
        aria-label={`Candlestick chart, ${visible.length} candles, last ${fmtNum(last.c)}`}
      >
        {/* grid + price axis */}
        <g className="text-ink-500">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={0} x2={plotW} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={0.15} />
              <text x={plotW + 6} y={y(t) + 4} fontSize={10} fill="currentColor" className="tabular-nums">
                {fmtNum(t)}
              </text>
            </g>
          ))}
          <line x1={plotW} x2={plotW} y1={0} y2={height - TIME_H} stroke="currentColor" strokeOpacity={0.3} />
        </g>

        {/* candles + volume */}
        {visible.map((c, i) => {
          const up = c.c >= c.o;
          const color = up ? UP : DOWN;
          const x = xOf(i);
          const bodyTop = y(Math.max(c.o, c.c));
          const bodyH = Math.max(1, Math.abs(y(c.o) - y(c.c)));
          const vh = (c.v / maxVol) * volH;
          return (
            <g key={c.t}>
              <line x1={x} x2={x} y1={y(c.h)} y2={y(c.l)} stroke={color} />
              <rect x={x - (STEP - 2) / 2} y={bodyTop} width={STEP - 2} height={bodyH} fill={color} />
              <rect x={x - (STEP - 2) / 2} y={volTop + volH - vh} width={STEP - 2} height={vh} fill={color} opacity={0.35} />
            </g>
          );
        })}

        {/* time axis */}
        <g className="text-ink-500">
          {visible.map((c, i) =>
            (visible.length - 1 - i) % labelEvery === 0 && xOf(i) > 30 ? (
              <text key={c.t} x={xOf(i)} y={height - 5} fontSize={10} fill="currentColor" textAnchor="middle">
                {timeLabel(c.t, minutes, spansDays)}
              </text>
            ) : null,
          )}
        </g>

        {/* position / order lines */}
        {lines
          .filter((l) => l.price >= lo && l.price <= hi)
          .map((l) => (
            <g key={l.label + l.price}>
              <line
                x1={0}
                x2={plotW}
                y1={y(l.price)}
                y2={y(l.price)}
                stroke={l.color}
                strokeDasharray={l.dashed ? '4 3' : undefined}
                strokeOpacity={0.9}
              />
              <text x={4} y={y(l.price) - 3} fontSize={10} fill={l.color} fontWeight={600}>
                {l.label} {fmtNum(l.price)}
              </text>
            </g>
          ))}

        {/* last price tag */}
        <g>
          <line x1={0} x2={plotW} y1={y(last.c)} y2={y(last.c)} stroke={last.c >= last.o ? UP : DOWN} strokeOpacity={0.5} strokeDasharray="1 3" />
          <rect x={plotW + 1} y={y(last.c) - 8} width={AXIS_W - 2} height={16} rx={3} fill={last.c >= last.o ? UP : DOWN} />
          <text x={plotW + 6} y={y(last.c) + 4} fontSize={10} fontWeight={700} fill="#0b0d1a" className="tabular-nums">
            {fmtNum(last.c)}
          </text>
        </g>

        {/* crosshair */}
        {hover !== null && (
          <line x1={xOf(hover)} x2={xOf(hover)} y1={0} y2={height - TIME_H} stroke="currentColor" className="text-ink-400" strokeOpacity={0.4} />
        )}
      </svg>
    </div>
  );
}
