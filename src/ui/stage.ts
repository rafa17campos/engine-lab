/**
 * The drawings' stage: a dark bench in both themes, so the flame and the hot gas glow.
 * Colours and small canvas helpers shared by the cutaway, the whole-engine view and the gas path.
 */
export type RGB = [number, number, number];

export const STAGE = {
  bg: '#0d1117',
  bgEdge: '#161c25',
  /** Empty space carved in the metal (ports, water jacket, crankcase). */
  hollow: '#070a0e',
  text: '#e8edf3',
  text2: '#93a0ae',
  line: 'rgba(160, 180, 200, 0.16)',
  steelHi: '#c9d2db',
  steel: '#8d98a5',
  steelLo: '#56606c',
  steelDark: '#343c46',
  edge: '#1b2129',
  coolant: '#1f4a6b',
  oil: '#6b4a12',
  fuel: [240, 220, 150] as RGB,
  fresh: [110, 190, 255] as RGB,
  burned: [120, 104, 96] as RGB,
  intake: '#3d9bff',
  exhaust: '#ff7a33',
  fire: '#ffc857',
};

const HEAT_STOPS: [number, RGB][] = [
  [300, [48, 110, 210]],
  [700, [120, 84, 200]],
  [1300, [226, 72, 56]],
  [2000, [255, 156, 40]],
  [2700, [255, 240, 190]],
];

/** Temperature to colour: cold charge blue, compressed gas violet, flame orange to white. */
export function heatRgb(T: number): RGB {
  if (T <= HEAT_STOPS[0][0]) return HEAT_STOPS[0][1];
  for (let i = 1; i < HEAT_STOPS.length; i++) {
    if (T <= HEAT_STOPS[i][0]) {
      const [t0, c0] = HEAT_STOPS[i - 1];
      const [t1, c1] = HEAT_STOPS[i];
      const f = (T - t0) / (t1 - t0);
      return c0.map((c, k) => Math.round(c + (c1[k] - c) * f)) as RGB;
    }
  }
  return HEAT_STOPS[HEAT_STOPS.length - 1][1];
}
export const rgb = (c: RGB, a = 1) => (a >= 1 ? `rgb(${c.join(',')})` : `rgba(${c.join(',')},${a})`);
export const heatColor = (T: number) => rgb(heatRgb(T));
export const mix = (a: RGB, b: RGB, f: number): RGB => a.map((v, k) => Math.round(v + (b[k] - v) * f)) as RGB;

/** Gas colour scale for the legends, as a CSS gradient. */
export const scaleGradient = `linear-gradient(to right, ${HEAT_STOPS.map(([T], k) => `${heatColor(T)} ${(k / (HEAT_STOPS.length - 1)) * 100}%`).join(', ')})`;

/** Fixed pseudo-random numbers in [0, 1): the same stipple and spray every frame. */
export function hash(k: number): number {
  const x = Math.sin(k * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Size the canvas to its CSS box at the screen's pixel density and return a cleared context. */
export function prepare(canvas: HTMLCanvasElement, H: number): { ctx: CanvasRenderingContext2D; W: number } {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth;
  const w = Math.round(W * dpr), h = Math.round(H * dpr);
  canvas.style.height = `${H}px`;
  // Setting the size clears the canvas and drops its state: only when it changes.
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.shadowBlur = 0;
  ctx.setLineDash([]);
  ctx.clearRect(0, 0, W, H);
  return { ctx, W };
}

/** Brushed steel across a part: light on the upper left, dark on the lower right. */
export function steel(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, tone = 0): CanvasGradient {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  const [a, b, c] = tone > 0 ? [STAGE.steel, STAGE.steelLo, STAGE.steelDark] : [STAGE.steelHi, STAGE.steel, STAGE.steelLo];
  g.addColorStop(0, a);
  g.addColorStop(0.5, b);
  g.addColorStop(1, c);
  return g;
}

/** A soft light added on top of what is drawn (flame on the walls, a hot pipe). */
export function glow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, colour: RGB, strength: number) {
  if (strength <= 0.01 || radius <= 0) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  g.addColorStop(0, rgb(colour, Math.min(strength, 1)));
  g.addColorStop(0.4, rgb(colour, Math.min(strength, 1) * 0.35));
  g.addColorStop(1, rgb(colour, 0));
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = g;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  ctx.restore();
}

export type Pt = { x: number; y: number };

/** Point at share t (0..1) along a polyline. */
export function along(path: Pt[], t: number): Pt {
  const seg: number[] = [];
  let total = 0;
  for (let k = 1; k < path.length; k++) {
    const l = Math.hypot(path[k].x - path[k - 1].x, path[k].y - path[k - 1].y);
    seg.push(l);
    total += l;
  }
  let d = Math.min(Math.max(t, 0), 1) * total;
  for (let k = 0; k < seg.length; k++) {
    if (d <= seg[k] || k === seg.length - 1) {
      const f = seg[k] > 0 ? Math.min(d / seg[k], 1) : 0;
      return { x: path[k].x + (path[k + 1].x - path[k].x) * f, y: path[k].y + (path[k + 1].y - path[k].y) * f };
    }
    d -= seg[k];
  }
  return path[path.length - 1];
}

/** A smooth curve through points, sampled: a port or a pipe as a polyline to walk along. */
export function smooth(points: Pt[], steps = 10): Pt[] {
  if (points.length < 3) return points;
  const out: Pt[] = [points[0]];
  for (let k = 0; k + 1 < points.length; k++) {
    const p0 = points[Math.max(k - 1, 0)], p1 = points[k], p2 = points[k + 1], p3 = points[Math.min(k + 2, points.length - 1)];
    for (let s = 1; s <= steps; s++) {
      const u = s / steps, u2 = u * u, u3 = u2 * u;
      // Catmull-Rom.
      out.push({
        x: 0.5 * (2 * p1.x + (p2.x - p0.x) * u + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * u2 + (3 * p1.x - p0.x - 3 * p2.x + p3.x) * u3),
        y: 0.5 * (2 * p1.y + (p2.y - p0.y) * u + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * u2 + (3 * p1.y - p0.y - 3 * p2.y + p3.y) * u3),
      });
    }
  }
  return out;
}

export function trace(ctx: CanvasRenderingContext2D, path: Pt[]) {
  ctx.beginPath();
  path.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
}
