import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { num } from '../format';

export interface Series {
  id: string;
  label: string;
  /** CSS colour, usually a palette variable. */
  color: string;
  x: number[];
  y: number[];
  dashed?: boolean;
  /** Draw the points as dots (no line). */
  dots?: boolean;
}

/** Shaded x-range. 'alert' is the critical tint (e.g. knocking); 'zone' is a neutral background (e.g. strokes). */
export interface Band {
  from: number;
  to: number;
  label: string;
  kind?: 'alert' | 'zone';
}

/** Labelled vertical reference line. */
export interface VLine {
  x: number;
  label: string;
  /** 'current' is drawn solid in the accent colour; 'ref' dashed and neutral; 'alert' dashed critical. */
  kind?: 'current' | 'ref' | 'alert';
}

interface Props {
  title: string;
  xLabel: string;
  /** Rotated y-axis label; omit when the title already carries the unit. */
  yLabel?: string;
  series: Series[];
  height?: number;
  xLog?: boolean;
  yLog?: boolean;
  xDomain?: [number, number];
  yDomain?: [number, number];
  /** 'x': hover reads every series at the cursor's x (monotonic data). 'xy': nearest point (loops, e.g. p-V). */
  hover?: 'x' | 'xy';
  /** Index into every series to highlight (animation position). */
  markerIndex?: number;
  xTicks?: number[];
  bands?: Band[];
  vlines?: VLine[];
  /** Thin neutral guide lines at these x values (e.g. TDC/BDC). */
  guides?: number[];
  /** Hide the x-axis title (stacked charts show it only on the bottom one). */
  hideXLabel?: boolean;
  formatX?: (v: number) => string;
  formatY?: (v: number) => string;
  /** Value text in the hover tooltip (defaults to formatY + unit). */
  formatTooltipY?: (v: number) => string;
  /** Unit appended to tooltip values. */
  unit?: string;
  /** Click picks the nearest point of the first series; receives its index. */
  onPick?: (index: number) => void;
  /** Shown at the bottom of the tooltip when onPick is set. */
  pickHint?: string;
  /** Shared crosshair: x value hovered in a sibling chart, and the callback to report ours. */
  syncX?: number | null;
  onHoverX?: (x: number | null) => void;
  /** Text alternative for screen readers (e.g. "Peak 54.6 bar at 22°"). */
  summary?: string;
}

const M = { top: 10, right: 14, bottom: 38, left: 54 };

function niceStep(span: number, count: number): number {
  const raw = span / Math.max(count, 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

/** Whether two values differ by no more than rounding: a range between them has no scale, and a step of it may not even add up. */
const same = (lo: number, hi: number) => hi - lo <= 1e-9 * Math.max(Math.abs(lo), Math.abs(hi));

export function linearTicks(lo: number, hi: number, count: number): number[] {
  if (same(lo, hi)) return [lo];
  const step = niceStep(hi - lo, count);
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
    for (const m of [1, 2, 5]) {
      const v = m * Math.pow(10, e);
      if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v);
    }
  }
  return out;
}

const fmtDefault = (v: number) => {
  const a = Math.abs(v);
  if (a === 0 || a >= 10) return num(v, 0);
  if (a >= 1) return num(v, Number.isInteger(v) ? 0 : 1);
  return num(v, Math.min(3, Math.max(1, -Math.floor(Math.log10(a)))));
};

let uid = 0;

function LineChartImpl(p: Props) {
  const height = p.height ?? 220;
  const ref = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(560);
  const [hover, setHover] = useState<{ px: number; py: number } | null>(null);
  const [descId] = useState(() => `chart-desc-${++uid}`);
  const bottom = p.hideXLabel ? 24 : M.bottom;
  const top = M.top + (p.vlines?.length ? 14 * p.vlines.length : 0);
  const left = p.yLabel ? M.left : M.left - 16;

  // track container width
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) setWidth(Math.max(240, Math.floor(e.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    const xs = p.series.flatMap((s) => s.x).filter((v) => Number.isFinite(v) && (!p.xLog || v > 0));
    const ys = p.series.flatMap((s) => s.y).filter((v) => Number.isFinite(v) && (!p.yLog || v > 0));
    let [x0, x1] = p.xDomain ?? [Math.min(...xs), Math.max(...xs)];
    let [y0, y1] = p.yDomain ?? [Math.min(...ys), Math.max(...ys)];
    if (!Number.isFinite(x0) || !Number.isFinite(x1)) [x0, x1] = [0, 1];
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) [y0, y1] = [0, 1];
    if (same(x0, x1)) x1 = x0 + 1;
    if (!p.yDomain) {
      if (p.yLog) { y0 /= 1.15; y1 *= 1.15; }
      else { const pad = (same(y0, y1) ? 1 : y1 - y0) * 0.06; y0 = y0 >= 0 && y0 - pad < 0 ? 0 : y0 - pad; y1 += pad; }
    }
    const iw = width - left - M.right;
    const ih = height - top - bottom;
    const fx = p.xLog ? (v: number) => (Math.log(v) - Math.log(x0)) / (Math.log(x1) - Math.log(x0)) : (v: number) => (v - x0) / (x1 - x0);
    const fy = p.yLog ? (v: number) => (Math.log(v) - Math.log(y0)) / (Math.log(y1) - Math.log(y0)) : (v: number) => (v - y0) / (y1 - y0);
    const sx = (v: number) => left + fx(v) * iw;
    const sy = (v: number) => top + ih - fy(v) * ih;
    const xTicks = p.xTicks ?? (p.xLog ? logTicks(x0, x1) : linearTicks(x0, x1, Math.max(3, Math.floor(iw / 80))));
    const yTicks = p.yLog ? logTicks(y0, y1) : linearTicks(y0, y1, Math.max(2, Math.floor(ih / 45)));
    const paths = p.series.map((s) => {
      let d = '';
      let pen = false;
      for (let i = 0; i < s.x.length; i++) {
        const okX = Number.isFinite(s.x[i]) && (!p.xLog || s.x[i] > 0);
        const okY = Number.isFinite(s.y[i]) && (!p.yLog || s.y[i] > 0);
        if (!okX || !okY) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${sx(s.x[i]).toFixed(1)},${sy(s.y[i]).toFixed(1)}`;
        pen = true;
      }
      return d;
    });
    return { x0, x1, y0, y1, iw, ih, sx, sy, xTicks, yTicks, paths };
  }, [p.series, p.xLog, p.yLog, p.xDomain, p.yDomain, p.xTicks, width, height, bottom, left, top]);

  const fx = p.formatX ?? fmtDefault;
  const fy = p.formatY ?? fmtDefault;
  const fTip = p.formatTooltipY ?? ((v: number) => (p.unit ? `${fy(v)} ${p.unit}` : fy(v)));

  // Pointer x in pixels, either ours or the sibling chart's.
  const hoverPx = hover ? hover.px : p.syncX != null && p.hover !== 'xy' ? geo.sx(p.syncX) : null;

  let readout: { x: number; y: number; rows: { s: Series; x: number; y: number }[] } | null = null;
  if (hoverPx !== null) {
    const rows: { s: Series; x: number; y: number }[] = [];
    let best: { d: number; s: Series; i: number } | null = null;
    for (const s of p.series) {
      if (p.hover === 'xy') {
        if (!hover) continue;
        for (let i = 0; i < s.x.length; i++) {
          const d = Math.hypot(geo.sx(s.x[i]) - hover.px, geo.sy(s.y[i]) - hover.py);
          if (!best || d < best.d) best = { d, s, i };
        }
      } else {
        let bi = -1, bd = Infinity;
        for (let i = 0; i < s.x.length; i++) {
          const d = Math.abs(geo.sx(s.x[i]) - hoverPx);
          if (d < bd) { bd = d; bi = i; }
        }
        if (bi >= 0 && bd < 30) rows.push({ s, x: s.x[bi], y: s.y[bi] });
      }
    }
    if (best && best.d < 40) rows.push({ s: best.s, x: best.s.x[best.i], y: best.s.y[best.i] });
    if (rows.length) readout = { x: geo.sx(rows[0].x), y: geo.sy(rows[0].y), rows };
  }

  const toData = (px: number) => {
    const f = (px - left) / geo.iw;
    return p.xLog ? Math.exp(Math.log(geo.x0) + f * (Math.log(geo.x1) - Math.log(geo.x0))) : geo.x0 + f * (geo.x1 - geo.x0);
  };

  const onMove = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const px = e.clientX - r.left;
    setHover({ px, py: e.clientY - r.top });
    p.onHoverX?.(toData(px));
  };
  const onLeave = () => {
    setHover(null);
    p.onHoverX?.(null);
  };

  const onClick = (e: React.MouseEvent) => {
    if (!p.onPick || !p.series.length) return;
    const r = ref.current!.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const s = p.series[0];
    let bi = -1, bd = Infinity;
    for (let i = 0; i < s.x.length; i++) {
      const d = p.hover === 'xy' ? Math.hypot(geo.sx(s.x[i]) - px, geo.sy(s.y[i]) - py) : Math.abs(geo.sx(s.x[i]) - px);
      if (d < bd) { bd = d; bi = i; }
    }
    if (bi >= 0) p.onPick(bi);
  };

  // Arrow keys move the picked point (±1, ±10 with Shift).
  const onKey = (e: React.KeyboardEvent) => {
    if (!p.onPick || p.markerIndex === undefined || !p.series.length) return;
    const n = p.series[0].x.length;
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowRight') p.onPick((p.markerIndex + step) % n);
    else if (e.key === 'ArrowLeft') p.onPick((p.markerIndex - step + n) % n);
    else return;
    e.preventDefault();
  };

  const showLegend = p.series.length >= 2;
  const inRange = (x: number) => x >= geo.x0 && x <= geo.x1;
  const zones = p.bands?.filter((b) => b.kind === 'zone') ?? [];
  const alerts = p.bands?.filter((b) => b.kind !== 'zone') ?? [];
  // Adjacent zones (the strokes) alternate shades; a zone on its own is always shaded.
  const shade: number[] = [];
  zones.forEach((b, i) => shade.push(i > 0 && zones[i - 1].to === b.from ? 1 - shade[i - 1] : 0));
  const bandRect = (b: Band) => {
    const a = Math.max(geo.sx(Math.max(b.from, geo.x0)), left);
    const z = Math.min(geo.sx(Math.min(b.to, geo.x1)), left + geo.iw);
    return { a, z };
  };

  return (
    <figure className="chart" ref={wrapRef}>
      <figcaption>
        <span className="chart-title">{p.title}</span>
        {showLegend && (
          <span className="legend">
            {p.series.map((s) => (
              <span key={s.id} className="legend-item">
                <svg width="18" height="8" aria-hidden>
                  <line x1="1" x2="17" y1="4" y2="4" stroke={s.color} strokeWidth="2" strokeDasharray={s.dashed ? '4 3' : undefined} strokeLinecap="round" />
                </svg>
                {s.label}
              </span>
            ))}
          </span>
        )}
      </figcaption>
      <svg
        ref={ref}
        width={width}
        height={height}
        onPointerMove={onMove}
        onPointerLeave={onLeave}
        onClick={onClick}
        onKeyDown={onKey}
        tabIndex={p.onPick ? 0 : undefined}
        className={p.onPick ? 'pickable' : undefined}
        role="img"
        aria-label={p.title}
        aria-describedby={p.summary ? descId : undefined}
      >
        {zones.map((b, i) => {
          const { a, z } = bandRect(b);
          return z > a ? (
            <g key={`z${i}`}>
              <rect x={a} y={top} width={z - a} height={geo.ih} className={`zone zone-${shade[i]}`} />
              {b.label && z - a > 40 && <text x={(a + z) / 2} y={top + 11} className="zone-label" textAnchor="middle">{b.label}</text>}
            </g>
          ) : null;
        })}
        {alerts.map((b, i) => {
          const { a, z } = bandRect(b);
          return z > a ? (
            <g key={`b${i}`}>
              <rect x={a} y={top} width={z - a} height={geo.ih} className="band" />
              <text x={(a + z) / 2} y={top + geo.ih - 6} className="band-label" textAnchor="middle">{b.label}</text>
            </g>
          ) : null;
        })}
        {geo.yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={left} x2={left + geo.iw} y1={geo.sy(t)} y2={geo.sy(t)} className="grid" />
            <text x={left - 6} y={geo.sy(t)} className="tick" textAnchor="end" dominantBaseline="middle">{fy(t)}</text>
          </g>
        ))}
        {p.guides?.filter(inRange).map((g) => (
          <line key={`g${g}`} x1={geo.sx(g)} x2={geo.sx(g)} y1={top} y2={top + geo.ih} className="guide" />
        ))}
        {geo.xTicks.map((t) => (
          <g key={`x${t}`}>
            <line x1={geo.sx(t)} x2={geo.sx(t)} y1={top + geo.ih} y2={top + geo.ih + 4} className="axis" />
            <text x={geo.sx(t)} y={top + geo.ih + 16} className="tick" textAnchor="middle">{fx(t)}</text>
          </g>
        ))}
        <line x1={left} x2={left + geo.iw} y1={top + geo.ih} y2={top + geo.ih} className="axis" />
        {!p.hideXLabel && <text x={left + geo.iw / 2} y={height - 4} className="axis-label" textAnchor="middle">{p.xLabel}</text>}
        {p.yLabel && <text transform={`translate(12 ${top + geo.ih / 2}) rotate(-90)`} className="axis-label" textAnchor="middle">{p.yLabel}</text>}
        {p.series.map((s, i) =>
          s.dots ? (
            s.x.map((x, j) => <circle key={`${s.id}${j}`} cx={geo.sx(x)} cy={geo.sy(s.y[j])} r={4} fill={s.color} className="dot" />)
          ) : (
            <path key={s.id} d={geo.paths[i]} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dashed ? '6 4' : undefined} />
          ),
        )}
        {p.vlines?.filter((v) => inRange(v.x)).map((v, i) => {
          const x = geo.sx(v.x);
          const anchor = x > left + geo.iw - 90 ? 'end' : 'start';
          return (
            <g key={`v${i}`} className={`vline vline-${v.kind ?? 'ref'}`}>
              <line x1={x} x2={x} y1={M.top + 13 + i * 14} y2={top + geo.ih} />
              <text x={anchor === 'end' ? x - 4 : x + 4} y={M.top + 9 + i * 14} textAnchor={anchor}>{v.label}</text>
            </g>
          );
        })}
        {p.markerIndex !== undefined &&
          // Every curve sampled like the first (same crank angles) shows where the cycle is.
          p.series.filter((s, k) => k === 0 || s.x.length === p.series[0].x.length).map((s) => {
            const i = Math.min(p.markerIndex!, s.x.length - 1);
            if (i < 0 || !Number.isFinite(s.y[i])) return null;
            return <circle key={`marker-${s.id}`} cx={geo.sx(s.x[i])} cy={geo.sy(s.y[i])} r={5} fill={s.color} className="marker" />;
          })}
        {readout && (
          <g pointerEvents="none">
            {p.hover !== 'xy' && <line x1={readout.x} x2={readout.x} y1={top} y2={top + geo.ih} className="crosshair" />}
            {readout.rows.map((r) => <circle key={r.s.id} cx={geo.sx(r.x)} cy={geo.sy(r.y)} r={4.5} fill={r.s.color} className="marker" />)}
          </g>
        )}
      </svg>
      {p.summary && <p id={descId} className="sr-only">{p.summary}</p>}
      {readout && hover && (
        <div className="tooltip" style={{ left: Math.max(0, Math.min(readout.x + 12, width - 200)), top: 30 }}>
          <div className="tooltip-x">{p.xLabel}: {fx(readout.rows[0].x)}</div>
          {readout.rows.map((r) => (
            <div key={r.s.id} className="tooltip-row">
              <span className="swatch" style={{ background: r.s.color }} />
              {p.series.length > 1 && <span>{r.s.label}</span>}
              <b>{fTip(r.y)}</b>
            </div>
          ))}
          {p.onPick && p.pickHint && <div className="tooltip-hint">{p.pickHint}</div>}
        </div>
      )}
    </figure>
  );
}

export const LineChart = memo(LineChartImpl);
