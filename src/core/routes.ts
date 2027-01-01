/**
 * Routes for the road simulation: homologation cycles (a target speed over time) and
 * roads (altitude and a speed limit over distance, e.g. a mountain pass), and a circuit
 * (no speed limits: only its corners, which each car takes as fast as its tyres let it).
 */
import { WLTC_CLASS3B, WLTC_PHASES } from './wltc';

export interface RoutePhase { name: string; from: number; to: number }

export interface TimeRoute {
  kind: 'time';
  /** Target speed at each second, m/s. */
  speeds: number[];
  phases: RoutePhase[];
  /** Flat road at this altitude, m. */
  altitude: number;
}

export interface DistanceRoute {
  kind: 'distance';
  /** Grid spacing, m; altitude (m) and speed limit (m/s) at each grid point. */
  dx: number;
  altitude: number[];
  limit: number[];
  phases: RoutePhase[];
  /** Corner radius at each grid point, m (Infinity on the straights): the car's grip sets the speed there. */
  radius?: number[];
  /** A circuit: no speed limits to fall short of, and the clock stops at the line without braking for it. */
  open?: boolean;
}

export type Route = TimeRoute | DistanceRoute;

export type RouteId = 'wltp' | 'nedc' | 'climb' | 'cruise' | 'circuit';

export interface ClimbSpec {
  /** Length of the climb, km, and its mean gradient, %. */
  length: number;
  gradient: number;
  startAltitude: number;
  /** Speed on the open road, km/h, and in the hairpins. */
  speed: number;
  hairpins: number;
  hairpinSpeed: number;
  /** Drive back down the same road. */
  descend: boolean;
}

export interface CruiseSpec { speed: number; gradient: number; length: number; altitude: number }

/** A circuit as a list of straights, each followed by a corner (radius m, angle °). */
export interface CircuitSegment { straight: number; radius: number; angle: number }
export interface CircuitSpec { laps: number; segments: CircuitSegment[] }

export interface RouteSpec { id: RouteId; climb: ClimbSpec; cruise: CruiseSpec; circuit: CircuitSpec }

export const DEFAULT_ROUTE: RouteSpec = {
  id: 'wltp',
  climb: { length: 12, gradient: 6.5, startAltitude: 1100, speed: 70, hairpins: 8, hairpinSpeed: 30, descend: true },
  cruise: { speed: 120, gradient: 0, length: 20, altitude: 0 },
  // A made-up 4.3 km layout: a long main straight into a hairpin, fast and slow corners.
  circuit: {
    laps: 3,
    segments: [
      { straight: 1000, radius: 20, angle: 180 },
      { straight: 350, radius: 150, angle: 70 },
      { straight: 250, radius: 60, angle: 90 },
      { straight: 500, radius: 300, angle: 40 },
      { straight: 150, radius: 35, angle: 120 },
      { straight: 600, radius: 90, angle: 90 },
      { straight: 200, radius: 45, angle: 100 },
      { straight: 300, radius: 250, angle: 60 },
    ],
  },
};

const kmh = (v: number) => v / 3.6;

/** WLTP: WLTC class 3b, 1800 s, 23.27 km. */
export function wltp(): TimeRoute {
  const names = ['low', 'medium', 'high', 'extraHigh'];
  return { kind: 'time', speeds: WLTC_CLASS3B.map(kmh), phases: WLTC_PHASES.map(([from, to], i) => ({ name: names[i], from, to })), altitude: 0 };
}

/**
 * NEDC (the European cycle before 2017): four urban ECE-15 cycles and one extra-urban
 * EUDC, 1180 s, 11.0 km. Built from the operations of Directive 70/220/EEC (gear changes
 * included): each pair is (seconds, km/h at the end), linear within an operation.
 */
export function nedc(): TimeRoute {
  const ece: [number, number][] = [
    [11, 0], [4, 15], [8, 15], [2, 10], [3, 0], [21, 0],
    [5, 15], [2, 15], [5, 32], [24, 32], [8, 10], [3, 0], [21, 0],
    [5, 15], [2, 15], [9, 35], [2, 35], [8, 50], [12, 50], [8, 35], [13, 35], [2, 35], [7, 10], [3, 0], [7, 0],
  ];
  const eudc: [number, number][] = [
    [20, 0], [5, 15], [2, 15], [9, 35], [2, 35], [8, 50], [2, 50], [13, 70], [50, 70], [8, 50], [69, 50],
    [13, 70], [50, 70], [35, 100], [30, 100], [20, 120], [10, 120], [16, 80], [8, 50], [10, 0], [20, 0],
  ];
  const segs = [...ece, ...ece, ...ece, ...ece, ...eudc];
  const speeds: number[] = [0];
  let v = 0;
  for (const [d, end] of segs) {
    for (let k = 1; k <= d; k++) speeds.push(kmh(v + ((end - v) * k) / d));
    v = end;
  }
  return { kind: 'time', speeds, phases: [{ name: 'urban', from: 0, to: 780 }, { name: 'extraUrban', from: 780, to: 1180 }], altitude: 0 };
}

/**
 * A mountain pass: a constant mean gradient (gently rolling, ±30 % of it, so it is not a
 * ramp), hairpins evenly spread that force the driver down to their speed, a stop at the
 * top and, optionally, the way back down.
 */
export function climb(c: ClimbSpec): DistanceRoute {
  const dx = 10;
  const len = c.length * 1000;
  const n = Math.max(2, Math.round(len / dx));
  const up: number[] = [c.startAltitude];
  for (let i = 1; i <= n; i++) {
    const x = i / n;
    const grade = (c.gradient / 100) * (1 + 0.3 * Math.sin(2 * Math.PI * 3 * x));
    up.push(up[i - 1] + grade * dx);
  }
  // Keep the mean gradient exact (on the flat there is none to keep).
  const scale = c.gradient ? ((c.gradient / 100) * len) / (up[n] - c.startAltitude) : 1;
  for (let i = 0; i <= n; i++) up[i] = c.startAltitude + (up[i] - c.startAltitude) * scale;
  const limitUp = up.map(() => kmh(c.speed));
  const pin = Math.round(25 / dx);
  for (let h = 1; h <= c.hairpins; h++) {
    const at = Math.round((h * n) / (c.hairpins + 1));
    for (let k = at - pin; k <= at + pin; k++) if (k >= 0 && k <= n) limitUp[k] = Math.min(limitUp[k], kmh(c.hairpinSpeed));
  }
  limitUp[0] = 0;
  limitUp[n] = 0;
  let altitude = up, limit = limitUp;
  const phases: RoutePhase[] = [{ name: 'up', from: 0, to: len }];
  if (c.descend) {
    altitude = [...up, ...up.slice(0, n).reverse()];
    limit = [...limitUp, ...limitUp.slice(0, n).reverse()];
    phases.push({ name: 'down', from: len, to: 2 * len });
  }
  return { kind: 'distance', dx, altitude, limit, phases };
}

/** Constant speed on a constant gradient, starting and ending at rest. */
export function cruise(c: CruiseSpec): DistanceRoute {
  const dx = 10;
  const n = Math.max(2, Math.round((c.length * 1000) / dx));
  const altitude = Array.from({ length: n + 1 }, (_, i) => c.altitude + (c.gradient / 100) * i * dx);
  const limit = altitude.map((_, i) => (i === 0 || i === n ? 0 : kmh(c.speed)));
  return { kind: 'distance', dx, altitude, limit, phases: [{ name: 'cruise', from: 0, to: n * dx }] };
}

/** Length of one lap, m. */
export const lapLength = (c: CircuitSpec): number => c.segments.reduce((s, g) => s + g.straight + (g.radius * g.angle * Math.PI) / 180, 0);

/**
 * A circuit: flat, with no speed limit; the corners are the only thing that slows the car
 * (their speed comes from its grip, in the road simulation). A standing start, then flying
 * laps; each lap is a phase.
 */
export function circuit(c: CircuitSpec): DistanceRoute {
  const dx = 5;
  const lap: number[] = [];
  for (const g of c.segments) {
    const nS = Math.max(0, Math.round(g.straight / dx));
    const nC = Math.max(1, Math.round((g.radius * g.angle * Math.PI) / 180 / dx));
    for (let i = 0; i < nS; i++) lap.push(Infinity);
    for (let i = 0; i < nC; i++) lap.push(Math.max(g.radius, 1));
  }
  const laps = Math.max(1, Math.round(c.laps));
  const radius = [...Array.from({ length: laps }, () => lap).flat(), lap[0] ?? Infinity];
  const n = radius.length - 1;
  const limit = radius.map((_, i) => (i === 0 ? 0 : Infinity));
  const phases: RoutePhase[] = Array.from({ length: laps }, (_, k) => ({ name: `lap:${k + 1}`, from: k * lap.length * dx, to: (k + 1) * lap.length * dx }));
  return { kind: 'distance', dx, altitude: new Array(n + 1).fill(0), limit, radius, phases, open: true };
}

export function buildRoute(r: RouteSpec): Route {
  switch (r.id) {
    case 'wltp': return wltp();
    case 'nedc': return nedc();
    case 'climb': return climb(r.climb);
    case 'cruise': return cruise(r.cruise);
    case 'circuit': return circuit(r.circuit ?? DEFAULT_ROUTE.circuit);
  }
}

/** Length of a route, m. */
export function routeLength(r: Route): number {
  if (r.kind === 'distance') return (r.altitude.length - 1) * r.dx;
  let s = 0;
  for (let i = 1; i < r.speeds.length; i++) s += 0.5 * (r.speeds[i] + r.speeds[i - 1]);
  return s;
}
