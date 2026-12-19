import { EngineConfig } from '../core/config';
import { EngineMap, lookup } from '../core/engineMap';
import { RoadResult } from '../core/roadSim';
import { playbackGain, SoundPoint, synthesize } from './sound';

/** Level follower for the playback compression, s. */
const LEVEL_TIME = 0.3;

/**
 * The sound of a drive along a route, made a stretch at a time as it plays. The exhaust
 * pulses come from full-throttle cycles of the full model at a few engine speeds; the
 * drive's engine speed, pedal and fuel cuts (a step every 0.1 s) set where between them it
 * is, and the learned map how big the pulses are at part load (their share of the full
 * throttle's air), how hot the gas is and how much the turbo blows.
 */
export class RoadSound {
  readonly duration: number;
  private readonly dt: number;
  private readonly rpm: Float32Array;
  private readonly cutAt: Uint8Array;
  private readonly theta: Float64Array;
  private readonly amp: Float32Array;
  private readonly temp: Float32Array;
  private readonly boost: Float32Array;
  private readonly shaft: Float32Array;
  private level = 0;

  constructor(private readonly result: RoadResult, map: EngineMap, private readonly points: SoundPoint[], private readonly config: EngineConfig) {
    const tr = result.trace;
    this.dt = tr.dt;
    this.rpm = tr.rpm;
    this.cutAt = tr.cut;
    const n = tr.rpm.length;
    this.duration = n * tr.dt;
    this.theta = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) this.theta[i + 1] = this.theta[i] + 3 * tr.dt * (tr.rpm[i] + tr.rpm[Math.min(i + 1, n - 1)]);
    this.amp = new Float32Array(n);
    this.temp = new Float32Array(n);
    this.boost = new Float32Array(n);
    this.shaft = new Float32Array(n);
    const pts = points;
    const full = (rpm: number) => {
      let a = 0;
      while (a < pts.length - 2 && pts[a + 1].rpm <= rpm) a++;
      const b = Math.min(a + 1, pts.length - 1);
      const f = b === a ? 0 : Math.min(Math.max((rpm - pts[a].rpm) / (pts[b].rpm - pts[a].rpm), 0), 1);
      return { boost: pts[a].boost + (pts[b].boost - pts[a].boost) * f, shaft: pts[a].turboSpeed + (pts[b].turboSpeed - pts[a].turboSpeed) * f };
    };
    for (let i = 0; i < n; i++) {
      const rpm = tr.rpm[i];
      const p = lookup(map, rpm, tr.pedal[i]);
      const top = lookup(map, rpm, 1);
      this.amp[i] = top.air > 0 ? Math.min(Math.max(p.air / top.air, 0), 1.2) : 1;
      this.temp[i] = p.exhaustT;
      const fl = full(rpm);
      this.boost[i] = Math.max(p.boost, 0);
      // The shaft speed goes roughly with the square root of the pressure it makes.
      this.shaft[i] = fl.boost > 0 ? fl.shaft * Math.sqrt(Math.min(this.boost[i] / fl.boost, 1.5)) : 0;
    }
  }

  /** Where in the drive's steps a time falls: index and weight towards the next. */
  private step(t: number): [number, number] {
    const x = Math.min(Math.max(t / this.dt, 0), this.rpm.length - 1);
    const i = Math.min(Math.floor(x), this.rpm.length - 1);
    return [i, x - i];
  }

  private lerp(v: Float32Array, t: number): number {
    const [i, f] = this.step(t);
    const j = Math.min(i + 1, v.length - 1);
    return v[i] + (v[j] - v[i]) * f;
  }

  /** Crank angle at a time, deg (engine speed linear within a step). */
  private angle(t: number): number {
    const [i, f] = this.step(t);
    const j = Math.min(i + 1, this.rpm.length - 1);
    const s = f * this.dt;
    return this.theta[i] + 6 * (this.rpm[i] * s + ((this.rpm[j] - this.rpm[i]) * s * s) / (2 * this.dt));
  }

  /** Start again (after a seek): the level follower starts from the first stretch. */
  reset() {
    this.level = 0;
  }

  /** `duration` seconds from `from`, ready to play (level compressed as the steady sound's). */
  chunk(from: number, duration: number, sampleRate: number): Float32Array {
    const synth = synthesize(this.points, this.config, {
      duration,
      continuous: { theta0: this.angle(from) },
      rpm: (t) => this.lerp(this.rpm, from + t),
      amp: (t) => this.lerp(this.amp, from + t),
      cut: (t) => this.cutAt[this.step(from + t)[0]],
      exhaustTemperature: (t) => this.lerp(this.temp, from + t),
      turbo: (t) => [this.lerp(this.boost, from + t), this.lerp(this.shaft, from + t)],
    }, sampleRate, true);
    const out = synth.samples;
    // Louder is louder, but compressed like the steady sound (square root of the level).
    const a = 1 - Math.exp(-1 / (LEVEL_TIME * sampleRate));
    let e2 = this.level > 0 ? this.level * this.level : synth.level * synth.level;
    for (let k = 0; k < out.length; k++) {
      e2 += a * (out[k] * out[k] - e2);
      const e = Math.sqrt(e2) || 1e-12;
      out[k] *= playbackGain(e) / e;
    }
    this.level = Math.sqrt(e2);
    return out;
  }

  /** Index of the result's recorded sample at a time. */
  sampleAt(t: number): number {
    const s = this.result.samples;
    let lo = 0, hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid].t <= t) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
}
