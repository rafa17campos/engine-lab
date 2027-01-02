import { EngineConfig, firingOffsets } from '../core/config';
import { CycleResult } from '../core/simulator';

/**
 * Engine sound synthesised from the simulation, in the time domain so the same chain
 * plays a steady operating point (looped) or a full-throttle pull through the dyno
 * sweep's points.
 *
 * 1. Source: each cylinder's exhaust-valve flow (the converged cycle of cylinder 1,
 *    shifted to every cylinder's firing angle), as volume flow in its primary pipe.
 * 2. Combustion variability: every pulse gets its cylinder's small fixed bias and a
 *    random change of its own (real combustion is never identical twice). Without it all
 *    cylinders are clones and only the firing frequency and its harmonics exist.
 * 3. Finite-amplitude propagation: each part of a pulse travels at c + (gamma + 1)/2 * u,
 *    so the crest catches up with the front and strong pulses steepen towards a shock
 *    (simple-wave theory), first along each primary, then along the collector and tail
 *    with the merged flow. This is what makes a racing engine rasp.
 * 4. Turbocharger: the turbine sits where the primaries meet. The wheel takes part of
 *    each pulse's energy and the housing smooths what is left, so a turbo engine sounds
 *    muffled. The compressor whistles at its shaft speed and blade-passing frequency,
 *    louder with more boost (it reaches the ear through the intake, not the silencer).
 * 5. Radiation: an open pipe end radiates like a monopole, pressure proportional to the
 *    rate of change of the outflow up to f = c / (2 pi a), a the tailpipe radius, and to
 *    the outflow itself above it. Road exhausts (catalyst or filter) add a silencer.
 *
 * Assumed (the engine model has no such parts): collector and tail length, the share of
 * the pulse the turbine lets through and its smoothing, the compressor blade count.
 */

/** Pipe after the primaries (collector and tail), m. */
export const TAIL_LENGTH = 0.5;
/** Primary pipe used when the engine has no exhaust runners, m (the simulator's default). */
export const DEFAULT_PRIMARY_DIAMETER = 0.035;
export const DEFAULT_PRIMARY_LENGTH = 0.3;
export const GAMMA_EXHAUST = 1.33;
export const R_GAS = 287;
/** Combustion variability: pulse-to-pulse (random) and cylinder-to-cylinder (fixed) shares. */
export const PULSE_VARIATION = 0.06;
export const CYLINDER_BIAS = 0.03;
/** Turbine: share of the pulsating flow it lets through (about −8 dB) and housing smoothing, Hz. */
export const TURBINE_TRANSMISSION = 0.4;
export const TURBINE_CUTOFF = 900;
/** Compressor whistle: level per bar of boost (relative to the exhaust RMS), full blades. */
export const WHISTLE_PER_BAR = 0.05;
export const COMPRESSOR_BLADES = 6;
/** Exhaust pulse of a cylinder whose fuel the rev limiter cut: only compressed air blows down. */
export const MOTORING_PULSE = 0.2;
/** Internal oversampling, so steep fronts and high firing frequencies keep their shape. */
const OVERSAMPLE = 2;
/** Steady sound: buffer length looped, s (long enough that its repetition is not heard). */
const LOOP_SECONDS = 2.5;
/** Playback: gain at the reference level (a 2-litre road engine at about 3500 rpm, full load). */
const BASE_GAIN = 0.3;
const REFERENCE_LEVEL = 150;
const MAX_LEVEL_RATIO = 2;

/** What the sound needs from one simulated operating point. */
export interface SoundPoint {
  rpm: number;
  /** Cylinder 1's exhaust-valve mass flow over the cycle, kg/s, 1 deg steps. */
  exhaustFlow: number[];
  exhaustTemperature: number;
  /** Turbocharger shaft speed, rpm, and boost, Pa (0 without turbo). */
  turboSpeed: number;
  boost: number;
}

export function soundPoint(r: CycleResult): SoundPoint | undefined {
  if (!r.trace) return undefined;
  return {
    rpm: r.rpm,
    exhaustFlow: r.trace.flowExhaust,
    exhaustTemperature: r.meanExhaustTemperature,
    turboSpeed: r.turbo?.speed ?? 0,
    boost: Math.max(r.turbo?.boost ?? 0, 0),
  };
}

function rms(v: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return Math.sqrt(s / Math.max(v.length, 1)) || 1e-12;
}

/** Deterministic hash of (a, b) to -1..1: the same pulse always gets the same variation. */
export function hash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return ((h >>> 0) / 4294967296) * 2 - 1;
}

/** Engine speed over time and whether the rev limiter is cutting fuel. */
export interface Trajectory {
  duration: number;
  rpm: (t: number) => number;
  limiter?: (t: number) => boolean;
  /** Looped buffer: pulses repeat every this many cycles so the loop joins seamlessly. */
  loopCycles?: number;
  /**
   * The point to use at time t: index into the points as given and a weight towards the
   * next one. Without it the points are a set of steady speeds, picked by engine speed.
   */
  pointAt?: (t: number) => [number, number];
  /**
   * A stretch of a longer run (the road): the functions also take negative times (the
   * pre-roll is the real run before it), `theta0` is the crank angle at t = 0, deg, so the
   * pulses carry on from the stretch before, and the following override the points' values.
   */
  continuous?: { theta0: number };
  /** Size of the exhaust pulses against the points' (part load: their share of the air). */
  amp?: (t: number) => number;
  /** Share of the pulses whose fuel is cut (0.5 on the rev limiter, 1 on the overrun). */
  cut?: (t: number) => number;
  exhaustTemperature?: (t: number) => number;
  /** Boost, Pa, and turbo shaft speed, rpm. */
  turbo?: (t: number) => [number, number];
}

/** Propagate a flow signal down a pipe with finite-amplitude steepening and resample it. */
function propagate(Q: Float64Array, area: number, length: number, c0: Float64Array, dt: number, out: Float64Array, add: boolean) {
  const n = Q.length;
  const beta = (GAMMA_EXHAUST + 1) / 2;
  const arrive = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const speed = Math.max(c0[i] + (beta * Q[i]) / area, 0.3 * c0[i]);
    arrive[i] = i * dt + length / speed;
    // A part of the wave that would overtake the one ahead of it has formed a shock.
    if (i > 0 && arrive[i] <= arrive[i - 1]) arrive[i] = arrive[i - 1] + 1e-12;
  }
  // Output sample k is what arrives at k*dt plus the nominal delay at the start.
  const delay = length / c0[0];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const t = k * dt + delay;
    while (j < n - 2 && arrive[j + 1] < t) j++;
    const f = Math.min(Math.max((t - arrive[j]) / (arrive[j + 1] - arrive[j]), 0), 1);
    const v = Q[j] + (Q[j + 1] - Q[j]) * f;
    out[k] = add ? out[k] + v : v;
  }
}

export interface Synth {
  /** Samples scaled to unit RMS (plus the whistle). */
  samples: Float32Array;
  /** Physical level before scaling: RMS of the radiated-pressure signal (arbitrary units). */
  level: number;
}

/** Synthesise `traj.duration` seconds at `sampleRate`. */
export function synthesize(points: SoundPoint[], config: EngineConfig, traj: Trajectory, sampleRate: number, raw = false): Synth {
  const pts = traj.pointAt ? points : [...points].sort((a, b) => a.rpm - b.rpm);
  const R = sampleRate * OVERSAMPLE;
  const dt = 1 / R;
  const pre = 0.15;
  const M = Math.round((traj.duration + pre) * R);
  const amb = config.ambient;

  // Per-point pulse as volume flow (m^3/s) in the primary.
  const shapes = pts.map((p) => {
    const rho = amb.pressure / (R_GAS * Math.max(p.exhaustTemperature, 300));
    return Float64Array.from(p.exhaustFlow, (m) => m / rho);
  });
  const nA = pts[0].exhaustFlow.length;

  // Engine speed, crank angle and interpolation between points over time.
  const theta = new Float64Array(M);
  const lo = new Int32Array(M);
  const w = new Float64Array(M);
  const c0 = new Float64Array(M);
  const boost = new Float64Array(M);
  const turbo = new Float64Array(M);
  const rpmAt = new Float64Array(M);
  const amp = new Float64Array(M).fill(1);
  const cut = new Float64Array(M);
  const cont = !!traj.continuous;
  const tt = (t: number) => (cont ? t : Math.max(t, 0));
  let th = -pre * traj.rpm(tt(-pre)) * 6;
  for (let i = 0; i < M; i++) {
    const t = i * dt - pre;
    const rpm = traj.rpm(tt(t));
    rpmAt[i] = rpm;
    theta[i] = th;
    th += rpm * 6 * dt;
    let a = 0, f = 0;
    if (traj.pointAt) [a, f] = traj.pointAt(tt(t));
    else {
      while (a < pts.length - 2 && pts[a + 1].rpm <= rpm) a++;
      const nb = Math.min(a + 1, pts.length - 1);
      f = nb === a ? 0 : Math.min(Math.max((rpm - pts[a].rpm) / (pts[nb].rpm - pts[a].rpm), 0), 1);
    }
    const b = Math.min(a + 1, pts.length - 1);
    lo[i] = a;
    w[i] = f;
    const T = traj.exhaustTemperature ? traj.exhaustTemperature(tt(t)) : pts[a].exhaustTemperature + (pts[b].exhaustTemperature - pts[a].exhaustTemperature) * f;
    c0[i] = Math.sqrt(GAMMA_EXHAUST * R_GAS * Math.max(T, 300));
    if (traj.turbo) [boost[i], turbo[i]] = traj.turbo(tt(t));
    else {
      boost[i] = pts[a].boost + (pts[b].boost - pts[a].boost) * f;
      turbo[i] = pts[a].turboSpeed + (pts[b].turboSpeed - pts[a].turboSpeed) * f;
    }
    if (traj.amp) amp[i] = traj.amp(tt(t));
    if (traj.cut) cut[i] = traj.cut(tt(t));
    else if (traj.limiter?.(t)) cut[i] = 0.5;
  }
  // A stretch of a longer run: the crank angle carries on from the one before.
  if (traj.continuous) {
    const shift = traj.continuous.theta0 - theta[Math.round(pre * R)];
    for (let i = 0; i < M; i++) theta[i] += shift;
  }

  // 1-3. Each primary: its pulses, varied, steepened along the primary, summed.
  const primaryD = config.exhaust.runnerLength ? config.exhaust.runnerDiameter ?? DEFAULT_PRIMARY_DIAMETER : DEFAULT_PRIMARY_DIAMETER;
  const primaryL = config.exhaust.runnerLength || DEFAULT_PRIMARY_LENGTH;
  const primaryA = (Math.PI / 4) * primaryD * primaryD;
  const offsets = firingOffsets(config);
  const merged = new Float64Array(M);
  const Q = new Float64Array(M);
  offsets.forEach((offset, cyl) => {
    const bias = 1 + CYLINDER_BIAS * hash(cyl, -1);
    for (let i = 0; i < M; i++) {
      const local = theta[i] - offset;
      let pulse = Math.floor(local / 720);
      if (traj.loopCycles) pulse = ((pulse % traj.loopCycles) + traj.loopCycles) % traj.loopCycles;
      let gain = amp[i] * bias * (1 + PULSE_VARIATION * hash(cyl, pulse));
      // Each pulse's fuel is cut or not as a whole: the cut share picks which.
      if (cut[i] > 0 && (hash(cyl + 101, pulse) + 1) / 2 < cut[i]) gain *= MOTORING_PULSE;
      const x = ((((local % 720) + 720) % 720) / 720) * nA;
      const i0 = Math.floor(x) % nA, i1 = (i0 + 1) % nA, fx = x - Math.floor(x);
      const sa = shapes[lo[i]], sb = shapes[Math.min(lo[i] + 1, shapes.length - 1)];
      const va = sa[i0] + (sa[i1] - sa[i0]) * fx;
      const vb = sb[i0] + (sb[i1] - sb[i0]) * fx;
      Q[i] = gain * (va + (vb - va) * w[i]);
    }
    propagate(Q, primaryA, primaryL, c0, dt, merged, true);
  });

  // 4. Turbine: lets through part of the pulsation, smoothed by its housing.
  if (config.turbo?.enabled) {
    const aMean = 1 - Math.exp((-2 * Math.PI * 5) / R);
    const aHousing = 1 - Math.exp((-2 * Math.PI * TURBINE_CUTOFF) / R);
    let mean = merged[0], smooth = 0;
    for (let i = 0; i < M; i++) {
      mean += aMean * (merged[i] - mean);
      smooth += aHousing * (merged[i] - mean - smooth);
      merged[i] = mean + TURBINE_TRANSMISSION * smooth;
    }
  }

  // 3b. Collector and tail, with the merged flow.
  const tailA = (Math.PI / 4) * config.exhaust.tailpipeDiameter ** 2;
  const tail = new Float64Array(M);
  propagate(merged, tailA, TAIL_LENGTH, c0, dt, tail, false);

  // 5. Radiation from the open end, then the silencer on road exhausts.
  const fc = Math.sqrt(1.4 * R_GAS * amb.temperature) / (Math.PI * config.exhaust.tailpipeDiameter);
  const aRad = 1 - Math.exp((-2 * Math.PI * fc) / R);
  const sig = new Float64Array(M);
  let y = 0;
  for (let i = 1; i < M; i++) {
    y += aRad * ((tail[i] - tail[i - 1]) * R - y);
    sig[i] = y;
  }
  const at = config.aftertreatment;
  if (at?.catalyst || at?.filter) {
    // Two-pole low-pass whose cutoff follows the engine speed (RBJ biquad, Q 0.7).
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, b0 = 0, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    for (let i = 0; i < M; i++) {
      if (i % 32 === 0) {
        const f0 = Math.min(600 + rpmAt[i] * 0.35, 4000);
        const wc = (2 * Math.PI * f0) / R, alpha = Math.sin(wc) / (2 * 0.7), cw = Math.cos(wc), a0 = 1 + alpha;
        b0 = (1 - cw) / 2 / a0; b1 = (1 - cw) / a0; b2 = b0; a1 = (-2 * cw) / a0; a2 = (1 - alpha) / a0;
      }
      const x0 = sig[i];
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0;
      sig[i] = y0;
    }
  }

  // Back to the output rate (pairwise average as a simple anti-alias filter), dropping the pre-roll.
  const start = Math.round(pre * R);
  const outLen = Math.round(traj.duration * sampleRate);
  const out = new Float32Array(outLen);
  for (let k = 0; k < outLen; k++) {
    let s = 0;
    for (let o = 0; o < OVERSAMPLE; o++) s += sig[Math.min(start + k * OVERSAMPLE + o, M - 1)];
    out[k] = s / OVERSAMPLE;
  }
  const r = rms(out);
  if (!raw) for (let k = 0; k < outLen; k++) out[k] /= r;

  // 4b. Compressor whistle: shaft order and blade passing.
  if (config.turbo?.enabled) {
    let p1 = 0, pB = 0;
    for (let k = 0; k < outLen; k++) {
      const i = Math.min(start + k * OVERSAMPLE, M - 1);
      let f1 = turbo[i] / 60;
      // In a loop, a whole number of turns per buffer so it joins without a click.
      if (traj.loopCycles) f1 = Math.round(f1 * traj.duration) / traj.duration;
      // Raw output has no unit RMS: the whistle goes against the exhaust's level instead.
      const level = WHISTLE_PER_BAR * Math.min(boost[i] / 1e5, 1.5) * (raw ? r : 1);
      p1 += (2 * Math.PI * f1) / sampleRate;
      pB += (2 * Math.PI * f1 * COMPRESSOR_BLADES) / sampleRate;
      let s = 0.3 * Math.sin(p1);
      if (f1 * COMPRESSOR_BLADES < 0.45 * sampleRate) s += Math.sin(pB);
      out[k] += level * s;
    }
  }
  return { samples: out, level: r };
}

/**
 * Playback gain for a physical level: louder engines are louder, but compressed (square
 * root) so idle stays audible and a Formula 1 engine does not drown everything else.
 */
export function playbackGain(level: number): number {
  return BASE_GAIN * Math.min(Math.sqrt(level / REFERENCE_LEVEL), MAX_LEVEL_RATIO);
}

/** A steady operating point, looped. */
export function steadySound(p: SoundPoint, config: EngineConfig, sampleRate: number): Synth {
  const cycle = 120 / p.rpm;
  const loopCycles = Math.max(1, Math.round(LOOP_SECONDS / cycle));
  return synthesize([p], config, { duration: loopCycles * cycle, rpm: () => p.rpm, loopCycles }, sampleRate);
}

/** Pull timing, s: hold at the first point, sweep to the last, bounce on the limiter, lift off. */
export const PULL = { hold: 1, sweep: 6, limiter: 1, lift: 0.5 };

/** Engine speed during a pull from `lo` to `hi` rpm (see PULL), and when the limiter cuts. */
export function pullTrajectory(lo: number, hi: number): Trajectory & { phase: (t: number) => 'hold' | 'sweep' | 'limiter' | 'lift' } {
  const { hold, sweep, limiter, lift } = PULL;
  const tLimit = hold + sweep, tLift = tLimit + limiter;
  return {
    duration: tLift + lift,
    rpm: (t) =>
      t < hold ? lo
      : t < tLimit ? lo + ((hi - lo) * (t - hold)) / sweep
      : t < tLift ? hi - 150 * (0.5 + 0.5 * Math.sin(t * 40))
      : hi - (hi - lo) * 0.3 * ((t - tLift) / lift),
    limiter: (t) => t >= tLimit,
    phase: (t) => (t < hold ? 'hold' : t < tLimit ? 'sweep' : t < tLift ? 'limiter' : 'lift'),
  };
}

/** Full-throttle pull through the dyno points: steady-state physics at each rpm (no turbo lag). */
export function pullSound(points: SoundPoint[], config: EngineConfig, sampleRate: number): Synth {
  const traj = pullTrajectory(Math.min(...points.map((p) => p.rpm)), Math.max(...points.map((p) => p.rpm)));
  const synth = synthesize(points, config, traj, sampleRate);
  const out = synth.samples;
  // Lifting off: fuel cut entirely, the sound dies away.
  const from = Math.round((PULL.hold + PULL.sweep + PULL.limiter) * sampleRate);
  for (let k = from; k < out.length; k++) out[k] *= Math.exp(-((k - from) / sampleRate) / 0.12);
  return synth;
}

/**
 * A transient test, cycle by cycle: `starts[i]` is when cycle i began, each with its own
 * exhaust pulses. Engine speed and pulse shape blend from one cycle to the next.
 */
export function sequenceSound(points: SoundPoint[], starts: number[], duration: number, config: EngineConfig, sampleRate: number): Synth {
  const find = (t: number) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= t) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  const frac = (i: number, t: number) => {
    const end = i + 1 < starts.length ? starts[i + 1] : duration;
    return end > starts[i] ? Math.min(Math.max((t - starts[i]) / (end - starts[i]), 0), 1) : 0;
  };
  return synthesize(points, config, {
    duration,
    rpm: (t) => {
      const i = find(t);
      const j = Math.min(i + 1, points.length - 1);
      return points[i].rpm + (points[j].rpm - points[i].rpm) * frac(i, t);
    },
    pointAt: (t) => {
      const i = find(t);
      return [i, frac(i, t)];
    },
  }, sampleRate);
}

/** Where a playing pull is: engine speed and phase. */
export interface PullPosition {
  rpm: number;
  phase: 'hold' | 'sweep' | 'limiter' | 'lift';
}

/** Volume everything is played at, after the limiter. */
export const MASTER_GAIN = 0.35;

/** Soft limiter: steep fronts would otherwise clip. */
export function softLimiter(ctx: BaseAudioContext): WaveShaperNode {
  const shaper = ctx.createWaveShaper();
  const curve = new Float32Array(1025);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i / 1024) * 2 - 1) * 2) / Math.tanh(2);
  shaper.curve = curve;
  return shaper;
}

export class EngineSound {
  private ctx: AudioContext | null = null;
  private shaper: WaveShaperNode | null = null;
  private gain: GainNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private loop: { point: SoundPoint; config: EngineConfig } | null = null;
  private pulling = false;
  private pullClock: { start: number; traj: ReturnType<typeof pullTrajectory> } | null = null;

  /** Position of the pull being played (in step with what is heard), or null. */
  pullPosition(): PullPosition | null {
    if (!this.pulling || !this.ctx || !this.pullClock) return null;
    const t = Math.min(Math.max(this.ctx.currentTime - this.pullClock.start, 0), this.pullClock.traj.duration);
    return { rpm: this.pullClock.traj.rpm(t), phase: this.pullClock.traj.phase(t) };
  }

  get playing(): boolean {
    return !!this.source;
  }

  private ensure(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.shaper = softLimiter(this.ctx);
      this.gain = this.ctx.createGain();
      this.gain.gain.value = 0;
      this.shaper.connect(this.gain).connect(this.ctx.destination);
    }
    this.wake();
    return this.ctx;
  }

  private start(data: Float32Array, scale: number, loop: boolean, onEnd?: () => void) {
    const ctx = this.ensure();
    const buffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
    const ch = buffer.getChannelData(0);
    for (let s = 0; s < data.length; s++) ch[s] = scale * data[s];
    if (!loop) {
      const fade = Math.min(256, data.length >> 6);
      for (let s = 0; s < fade; s++) {
        const k = s / fade;
        ch[s] *= k;
        ch[ch.length - 1 - s] *= k;
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = loop;
    src.connect(this.shaper!);
    const now = ctx.currentTime;
    src.start(now);
    if (this.source) {
      const old = this.source;
      old.onended = null;
      old.stop(now + 0.08);
    }
    this.source = src;
    if (onEnd) src.onended = onEnd;
    this.gain!.gain.cancelScheduledValues(now);
    this.gain!.gain.setTargetAtTime(MASTER_GAIN, now, 0.04);
  }

  /** Loop a steady operating point (or swap to a new one). */
  play(point: SoundPoint, config: EngineConfig) {
    this.loop = { point, config };
    if (this.pulling) return;
    const ctx = this.ensure();
    const s = steadySound(point, config, ctx.sampleRate);
    this.start(s.samples, playbackGain(s.level), true);
  }

  /** Play a full-throttle pull once, then go back to the steady loop if there was one. */
  playPull(points: SoundPoint[], config: EngineConfig, onEnd?: () => void) {
    this.dropPull(false);
    const ctx = this.ensure();
    this.pulling = true;
    const s = pullSound(points, config, ctx.sampleRate);
    this.start(s.samples, playbackGain(s.level), false, this.ending(ctx, onEnd));
    const rpms = points.map((p) => p.rpm);
    this.pullClock = { start: ctx.currentTime, traj: pullTrajectory(Math.min(...rpms), Math.max(...rpms)) };
  }

  private clip: { start: number; duration: number } | null = null;

  /** Play a computed transient once; `clipTime()` then says where it is. */
  playSequence(points: SoundPoint[], starts: number[], duration: number, config: EngineConfig, onEnd?: () => void) {
    this.dropPull(false);
    const ctx = this.ensure();
    this.pulling = true;
    const s = sequenceSound(points, starts, duration, config, ctx.sampleRate);
    this.start(s.samples, playbackGain(s.level), false, this.ending(ctx, onEnd));
    this.clip = { start: ctx.currentTime, duration };
  }

  /** Seconds into the transient being played (in step with what is heard), or null. */
  clipTime(): number | null {
    if (!this.pulling || !this.ctx || !this.clip) return null;
    return Math.min(Math.max(this.ctx.currentTime - this.clip.start, 0), this.clip.duration);
  }

  // ---- a long run played as it is made, a stretch at a time
  private stream: { t0: number; from: number; next: number; end: number; timer: number; sources: AudioBufferSourceNode[]; onEnd?: () => void } | null = null;

  /**
   * Play `make`'s stretches from `from` to `end` seconds, in real time. Stretches overlap
   * by a few milliseconds and cross-fade, so their joins are not heard.
   */
  playStream(make: (from: number, duration: number, sampleRate: number) => Float32Array, from: number, end: number, onEnd?: () => void) {
    this.stopStream();
    const ctx = this.ensure();
    const STRETCH = 1, OVERLAP = 0.02, AHEAD = 1.5;
    const st = { t0: ctx.currentTime + 0.1, from, next: from, end, timer: 0, sources: [] as AudioBufferSourceNode[], onEnd };
    this.stream = st;
    const fill = () => {
      if (this.stream !== st) return;
      while (st.next < st.end && st.t0 + (st.next - st.from) < ctx.currentTime + AHEAD) {
        const dur = Math.min(STRETCH, st.end - st.next);
        const data = make(st.next, dur + OVERLAP, ctx.sampleRate);
        const buffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
        const ch = buffer.getChannelData(0);
        ch.set(data);
        const fade = Math.min(Math.round(OVERLAP * ctx.sampleRate), data.length >> 1);
        for (let k = 0; k < fade; k++) {
          const g = k / fade;
          ch[k] *= g;
          ch[ch.length - 1 - k] *= g;
        }
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(this.shaper!);
        src.start(st.t0 + (st.next - st.from));
        st.sources.push(src);
        src.onended = () => { st.sources = st.sources.filter((x) => x !== src); };
        st.next += dur;
      }
      if (st.next >= st.end && ctx.currentTime > st.t0 + (st.end - st.from)) {
        this.stopStream();
        st.onEnd?.();
      }
    };
    this.gain!.gain.cancelScheduledValues(ctx.currentTime);
    this.gain!.gain.setTargetAtTime(MASTER_GAIN, ctx.currentTime, 0.04);
    fill();
    st.timer = window.setInterval(fill, 200);
  }

  /** Seconds into the run being streamed (as heard), or null. */
  streamTime(): number | null {
    const st = this.stream;
    if (!st || !this.ctx) return null;
    return Math.min(Math.max(st.from + this.ctx.currentTime - st.t0, st.from), st.end);
  }

  stopStream() {
    const st = this.stream;
    if (!st) return;
    this.stream = null;
    window.clearInterval(st.timer);
    const now = this.ctx?.currentTime ?? 0;
    this.gain?.gain.setTargetAtTime(0, now, 0.03);
    for (const src of st.sources) { src.onended = null; try { src.stop(now + 0.15); } catch { /* not started */ } }
  }

  private hushed = false;

  /**
   * Silent for as long as something else is heard (real-time driving), then as it was: the steady
   * sound goes on, whatever was asked of it meanwhile, but a run being played is over.
   */
  hush(on: boolean) {
    if (on === this.hushed) return;
    this.hushed = on;
    if (on) this.dropPull();
    this.wake();
  }

  /** Running, or suspended while hushed. */
  private wake() {
    const ctx = this.ctx;
    if (!ctx) return;
    const { hushed } = this;
    // Both take a while, and one asked for before the other has landed may do nothing: once there, it looks again.
    (hushed ? ctx.suspend() : ctx.resume()).then(() => { if (this.hushed !== hushed) this.wake(); }).catch(() => {});
  }

  stopPull() {
    if (this.pulling) this.source?.stop();
  }

  /** The end of the pull or the run being played, once, with the steady sound back unless something else follows. */
  private endPull: ((back: boolean) => void) | null = null;

  private ending(ctx: AudioContext, onEnd?: () => void): () => void {
    this.endPull = (back) => {
      this.pulling = false;
      this.pullClock = null;
      this.clip = null;
      this.source = null;
      onEnd?.();
      if (!back) return;
      if (this.loop) this.play(this.loop.point, this.loop.config);
      else this.gain?.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    };
    return () => this.endPull?.(true);
  }

  /** End it now, without waiting for the audio thread to say so: suspended, it never does. */
  private dropPull(back = true) {
    if (!this.pulling || !this.source) return;
    this.source.onended = null;
    // What follows comes in over it.
    this.source.stop(back ? 0 : this.ctx!.currentTime + 0.08);
    this.endPull?.(back);
  }

  stop() {
    this.loop = null;
    if (!this.ctx || !this.source || this.pulling) return;
    const now = this.ctx.currentTime;
    this.gain!.gain.setTargetAtTime(0, now, 0.05);
    this.source.stop(now + 0.3);
    this.source = null;
  }
}
