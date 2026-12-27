/** The rev counter and the rolling charts, drawn on canvases every frame, away from React. */
import { num } from '../format';

export interface ScreenColors { text: string; soft: string; grid: string; line: string; second: string; alert: string; surface: string; track: string }

export function screenColors(el: Element): ScreenColors {
  const css = getComputedStyle(el);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return { text: v('--text-primary'), soft: v('--text-secondary'), grid: v('--grid'), line: v('--series-1'), second: v('--series-2'), alert: v('--critical'), surface: v('--surface-1'), track: v('--surface-2') };
}

/** Size a canvas to its box on the page, sharp on any screen; returns its size in CSS pixels. */
export function fit(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } {
  const ratio = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const pw = Math.round(w * ratio), ph = Math.round(h * ratio);
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { ctx, w, h };
}

const FROM = 0.75 * Math.PI, SWEEP = 1.5 * Math.PI;

/** The rev counter: a needle over the range up to the limit, the last stretch in red. */
export function drawDial(canvas: HTMLCanvasElement, c: ScreenColors, rpm: number, limit: number, limiting: boolean) {
  const { ctx, w, h } = fit(canvas);
  if (!w || !h) return;
  const step = limit > 10000 ? 2000 : limit > 5200 ? 1000 : 500;
  const top = Math.ceil((limit * 1.04) / step) * step;
  const R = Math.min(w / 2, h / 1.72) - 4;
  const cx = w / 2, cy = R + 4;
  const at = (n: number) => FROM + SWEEP * Math.min(Math.max(n / top, 0), 1);
  ctx.clearRect(0, 0, w, h);
  ctx.lineCap = 'butt';
  const arc = (a: number, b: number, color: string, width: number, r = R) => { ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.arc(cx, cy, r - width / 2, a, b); ctx.stroke(); };
  arc(FROM, FROM + SWEEP, c.track, 12);
  arc(at(limit), FROM + SWEEP, c.alert, 12);
  arc(FROM, at(rpm), limiting ? c.alert : c.line, 12);
  ctx.fillStyle = c.soft;
  ctx.font = '12px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let n = 0; n <= top; n += step) {
    const a = at(n), long = step === 500 ? n % 1000 === 0 : true;
    ctx.beginPath();
    ctx.strokeStyle = c.soft;
    ctx.lineWidth = 1.5;
    ctx.moveTo(cx + Math.cos(a) * (R - 15), cy + Math.sin(a) * (R - 15));
    ctx.lineTo(cx + Math.cos(a) * (R - (long ? 23 : 19)), cy + Math.sin(a) * (R - (long ? 23 : 19)));
    ctx.stroke();
    if (long) ctx.fillText(String(n / 1000), cx + Math.cos(a) * (R - 33), cy + Math.sin(a) * (R - 33));
  }
  const a = at(rpm);
  ctx.beginPath();
  ctx.strokeStyle = c.text;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.moveTo(cx + Math.cos(a) * (R * 0.62), cy + Math.sin(a) * (R * 0.62));
  ctx.lineTo(cx + Math.cos(a) * (R - 3), cy + Math.sin(a) * (R - 3));
  ctx.stroke();
}

/** Seconds the charts show, and how often a point is kept, s. */
export const HISTORY = 10;
const EVERY = 1 / 50;

/** The last seconds of each figure, in rings of fixed length. */
export class History {
  private readonly size = Math.ceil(HISTORY / EVERY) + 2;
  readonly t = new Float64Array(this.size);
  readonly values: Float32Array[];
  private head = 0;
  count = 0;

  constructor(kinds: number) {
    this.values = Array.from({ length: kinds }, () => new Float32Array(this.size));
  }

  clear() { this.count = 0; }

  push(t: number, ...v: number[]) {
    if (this.count && t - this.t[this.head] < EVERY) return;
    this.head = (this.head + 1) % this.size;
    this.t[this.head] = t;
    v.forEach((x, k) => { this.values[k][this.head] = x; });
    this.count = Math.min(this.count + 1, this.size);
  }

  /** Index of the i-th point back from the newest. */
  back(i: number): number { return (this.head - i + this.size) % this.size; }
}

export interface Strip { label: string; unit: string; lines: { kind: number; color: 'line' | 'second' }[]; lo: number; hi: number; digits: number }

/** One strip per figure under each other, the newest at the right edge. */
export function drawStrips(canvas: HTMLCanvasElement, c: ScreenColors, history: History, now: number, strips: Strip[]) {
  const { ctx, w, h } = fit(canvas);
  if (!w || !h) return;
  ctx.clearRect(0, 0, w, h);
  const each = h / strips.length;
  ctx.font = '12px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  strips.forEach((s, k) => {
    const top = k * each + 18, bottom = (k + 1) * each - 5;
    const y = (v: number) => bottom - ((Math.min(Math.max(v, s.lo), s.hi) - s.lo) / (s.hi - s.lo)) * (bottom - top);
    ctx.lineWidth = 1;
    ctx.strokeStyle = c.grid;
    ctx.beginPath();
    for (const v of s.lo < 0 ? [s.lo, 0, s.hi] : [s.lo, s.hi]) { ctx.moveTo(0, Math.round(y(v)) + 0.5); ctx.lineTo(w, Math.round(y(v)) + 0.5); }
    for (let q = 0; q < HISTORY; q += 2) { const x = Math.round(w * (1 - q / HISTORY)) - 0.5; ctx.moveTo(x, top); ctx.lineTo(x, bottom); }
    ctx.stroke();
    ctx.fillStyle = c.soft;
    ctx.textAlign = 'left';
    ctx.fillText(s.label, 0, k * each + 2);
    ctx.textAlign = 'right';
    ctx.fillText(`${num(s.lo, s.digits)} – ${num(s.hi, s.digits)} ${s.unit}`, w, k * each + 2);
    for (const line of s.lines) {
      const v = history.values[line.kind];
      ctx.beginPath();
      ctx.strokeStyle = c[line.color];
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      if (line.color === 'second') ctx.setLineDash([5, 3]);
      for (let i = 0; i < history.count; i++) {
        const j = history.back(i);
        const age = now - history.t[j];
        if (age > HISTORY) break;
        const x = w * (1 - age / HISTORY);
        if (i) ctx.lineTo(x, y(v[j])); else ctx.moveTo(x, y(v[j]));
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  });
}
