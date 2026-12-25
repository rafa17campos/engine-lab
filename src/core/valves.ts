import { ValveSpec } from './config';

/**
 * Intake lift of the 2008 Honda RA808E Formula 1 V8: cam angle, degrees, and lift, mm, read off fig. 7 of
 * Hayakawa et al., Development of Valvetrain for Formula One Engine (Honda R&D Technical Review,
 * F1 Special, 2009), ramps off.
 */
const RACING_CAM = [
  [39, 0], [45, 0.2], [52, 0.65], [60, 1.6], [66, 2.6], [75, 4.7], [80, 5.9], [85, 7.5], [90, 8.7],
  [95, 9.9], [100, 11], [105, 12], [110, 12.7], [116, 13.2], [122, 13.3], [128, 13.15], [135, 12.5], [140, 11.8],
  [146, 10.8], [152, 9.5], [157, 8.2], [163, 6.5], [170, 4.5], [175, 3], [180, 1.7], [184, 1], [194, 0],
];
const RACING_CAM_START = 39, RACING_CAM_SPAN = 155, RACING_CAM_PEAK = 13.3;
/**
 * Lift over valve diameter and discharge coefficient on the curtain area, both intake valves open,
 * measured on the head of a high performance engine (stroke/bore 0.431): Algieri, Fluid dynamic
 * efficiency of a high performance multi-valve internal combustion engine during the intake phase,
 * Thermal Science 17 (2013) 25, fig. 3. Not measured past 0.4, where the area is held: more lift adds nothing.
 */
const RACING_PORT_LIMIT = 0.4;
const RACING_PORT = [
  [0.05, 0.676], [0.075, 0.688], [0.1, 0.685], [0.125, 0.67], [0.15, 0.648], [0.175, 0.633], [0.2, 0.612], [0.225, 0.585],
  [0.25, 0.556], [0.275, 0.524], [0.3, 0.498], [0.325, 0.473], [0.35, 0.451], [0.375, 0.43], [0.4, 0.41],
];

/** Straight lines between the points of a table; its end values outside. */
function table(t: number[][], x: number): number {
  if (x <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    if (x <= t[i][0]) return t[i - 1][1] + ((t[i][1] - t[i - 1][1]) * (x - t[i - 1][0])) / (t[i][0] - t[i - 1][0]);
  }
  return t[t.length - 1][1];
}

/**
 * Valve lift law. Seat-to-seat events, with a sin^1.5 shape that has the gentle
 * ramps and full flanks of a real cam profile, or a racing cam's measured one.
 */
export class Valve {
  readonly openAngle: number;
  readonly duration: number;

  constructor(readonly spec: ValveSpec, kind: 'intake' | 'exhaust') {
    if (kind === 'intake') {
      this.openAngle = 360 - spec.open;
      this.duration = spec.open + 180 + spec.close;
    } else {
      this.openAngle = 180 - spec.open;
      this.duration = spec.open + 180 + spec.close;
    }
  }

  get closeAngle(): number {
    return this.openAngle + this.duration;
  }

  /** Lift in m at a local crank angle (any range; the event repeats every 720 deg). */
  lift(deg: number): number {
    const d = (((deg - this.openAngle) % 720) + 720) % 720;
    if (d >= this.duration) return 0;
    if (this.spec.cam === 'racing') return (this.spec.maxLift * table(RACING_CAM, RACING_CAM_START + (RACING_CAM_SPAN * d) / this.duration)) / RACING_CAM_PEAK;
    const s = Math.sin((Math.PI * d) / this.duration);
    return this.spec.maxLift * s * Math.sqrt(s);
  }

  /** Crank degrees from opening (or to closing: the curve is taken as symmetric) at which the lift is `lift`, m. */
  rampTo(lift: number): number {
    let d = 0;
    while (d < this.duration / 2 && this.lift(this.openAngle + d) < lift) d += 0.5;
    return d;
  }

  /** Effective flow area (Cd included): curtain area, limited by the port throat. */
  effectiveArea(deg: number): number {
    return this.areaAtLift(this.lift(deg));
  }

  areaAtLift(L: number): number {
    if (L <= 0) return 0;
    const D = this.spec.diameter;
    const curtain = Math.PI * D * L;
    if (this.spec.port === 'racing') {
      const l = Math.min(L, RACING_PORT_LIMIT * D);
      return this.spec.count * (Math.PI * D * l) * table(RACING_PORT, l / D);
    }
    const port = 0.85 * (Math.PI / 4) * D * D; // throat minus valve stem
    return this.spec.count * this.spec.cd * Math.min(curtain, port);
  }
}

/** Lift over valve diameter past which more lift only strains the valve train, and what it is best kept to. */
export const usefulLift = (v: ValveSpec): { warn: number; keep: number } => (v.port === 'racing' ? { warn: RACING_PORT_LIMIT, keep: RACING_PORT_LIMIT } : { warn: 0.35, keep: 0.3 });
