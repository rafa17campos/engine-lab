import { ValveSpec } from './config';

/**
 * Valve lift law. Seat-to-seat events, with a sin^1.5 shape that has the gentle
 * ramps and full flanks of a real cam profile.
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
    const s = Math.sin((Math.PI * d) / this.duration);
    return this.spec.maxLift * s * Math.sqrt(s);
  }

  /** Effective flow area (Cd included): curtain area, limited by the port throat. */
  effectiveArea(deg: number): number {
    const L = this.lift(deg);
    if (L <= 0) return 0;
    const D = this.spec.diameter;
    const curtain = Math.PI * D * L;
    const port = 0.85 * (Math.PI / 4) * D * D; // throat minus valve stem
    return this.spec.count * this.spec.cd * Math.min(curtain, port);
  }
}
