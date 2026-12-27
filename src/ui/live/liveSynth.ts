/**
 * The engine's sound a sample at a time, for driving: the synthesis of sound.ts (same exhaust
 * pulses, steepening, turbine, tail, radiation, silencer and whistle) with its state kept from one
 * block to the next, so it can follow a pedal nobody has pressed yet. There a finished trace is
 * made into stretches, each with a pre-roll; here nothing is looked at ahead and nothing is
 * computed twice: the only delay is the time the gas takes down the pipes, a couple of ms.
 *
 * It runs in an audio worklet (liveWorklet.ts): no DOM, no allocation while it plays.
 */
import { EngineConfig, firingOffsets } from '../../core/config';
import {
  COMPRESSOR_BLADES, CYLINDER_BIAS, DEFAULT_PRIMARY_DIAMETER, DEFAULT_PRIMARY_LENGTH, GAMMA_EXHAUST, hash, MOTORING_PULSE,
  playbackGain, PULSE_VARIATION, R_GAS, SoundPoint, TAIL_LENGTH, TURBINE_CUTOFF, TURBINE_TRANSMISSION, WHISTLE_PER_BAR,
} from '../sound';

/** What the synthesiser needs of an engine, as plain data (it crosses to the audio thread). */
export interface LiveVoice {
  rpms: number[];
  /** Full-pedal exhaust-valve flow over a cycle at each speed, m³/s. */
  shapes: Float64Array[];
  /** Turbo shaft speed, rpm, and boost, Pa, at full pedal at each speed. */
  shaft: number[];
  boost: number[];
  /** Firing angle of each cylinder, deg. */
  offsets: number[];
  primaryArea: number;
  primaryLength: number;
  tailArea: number;
  /** Radiation corner of the open end, Hz. */
  corner: number;
  turbo: boolean;
  silencer: boolean;
}

/** Where the engine is: speed, air against full pedal's, share of pulses without fuel, exhaust K, boost Pa. */
export interface LiveControl { rpm: number; amp: number; cut: number; temperature: number; boost: number }

export function liveVoice(points: SoundPoint[], config: EngineConfig): LiveVoice {
  const pts = [...points].sort((a, b) => a.rpm - b.rpm);
  const amb = config.ambient, ex = config.exhaust;
  const d = ex.runnerLength ? ex.runnerDiameter ?? DEFAULT_PRIMARY_DIAMETER : DEFAULT_PRIMARY_DIAMETER;
  return {
    rpms: pts.map((p) => p.rpm),
    shapes: pts.map((p) => { const rho = amb.pressure / (R_GAS * Math.max(p.exhaustTemperature, 300)); return Float64Array.from(p.exhaustFlow, (m) => m / rho); }),
    shaft: pts.map((p) => p.turboSpeed),
    boost: pts.map((p) => p.boost),
    offsets: firingOffsets(config),
    primaryArea: (Math.PI / 4) * d * d,
    primaryLength: ex.runnerLength || DEFAULT_PRIMARY_LENGTH,
    tailArea: (Math.PI / 4) * ex.tailpipeDiameter ** 2,
    corner: Math.sqrt(1.4 * R_GAS * amb.temperature) / (Math.PI * ex.tailpipeDiameter),
    turbo: !!config.turbo?.enabled,
    silencer: !!(config.aftertreatment?.catalyst || config.aftertreatment?.filter),
  };
}

const BETA = (GAMMA_EXHAUST + 1) / 2;
/** Level follower of the playback compression, s (as RoadSound's). */
const LEVEL_TIME = 0.3;
/** Crank angle after firing at which a pulse's fuel is decided: burning, long before its valve opens. */
const DECIDE = 60;
/** Slowest part of a wave against the sound speed, and the coldest gas, K: how long a pipe can hold it. */
const SLOWEST = 0.3, COLDEST = 300;

/** Finite-amplitude waves down a pipe: what goes in at a time comes out when it arrives. */
class Pipe {
  private readonly size: number;
  private readonly arrive: Float64Array;
  private readonly value: Float64Array;
  private head = 0;
  private tail = 0;

  constructor(private readonly area: number, private readonly length: number, rate: number, from: number) {
    let n = 64;
    while (n < (length / (SLOWEST * Math.sqrt(GAMMA_EXHAUST * R_GAS * COLDEST))) * rate + 8) n *= 2;
    this.size = n;
    this.arrive = new Float64Array(n).fill(from);
    this.value = new Float64Array(n);
  }

  /** Flow q enters at t with sound speed c; returns what comes out at t. */
  step(t: number, q: number, c: number): number {
    const { arrive, value } = this;
    const mask = this.size - 1;
    const speed = Math.max(c + (BETA * q) / this.area, SLOWEST * c);
    const last = arrive[this.head];
    this.head = (this.head + 1) & mask;
    // A part of the wave that would overtake the one ahead of it has formed a shock.
    arrive[this.head] = Math.max(t + this.length / speed, last + 1e-9);
    value[this.head] = q;
    let j = this.tail;
    while (((j + 1) & mask) !== this.head && arrive[(j + 1) & mask] < t) j = (j + 1) & mask;
    this.tail = j;
    const k = (j + 1) & mask;
    const f = (t - arrive[j]) / (arrive[k] - arrive[j]);
    return value[j] + (value[k] - value[j]) * (f < 0 ? 0 : f > 1 ? 1 : f);
  }
}

export class LiveSynth {
  private readonly cylinders: number;
  private readonly angle: Float64Array;
  private readonly pulse: Int32Array;
  private readonly gain: Float64Array;
  private readonly decided: Uint8Array;
  private readonly primaries: Pipe[];
  private readonly tail: Pipe;
  private over: 1 | 2 = 2;
  private t = 0;
  // Filters.
  private mean = 0; private housing = 0; private tailWas = 0; private radiated = 0;
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  private b0 = 0; private b1 = 0; private a1 = 0; private a2 = 0; private sinceTune = 1e9;
  private shaftPhase = 0; private bladePhase = 0;
  private level = 0;
  // Controls now, and their slope towards the last ones given.
  private now: LiveControl = { rpm: 1000, amp: 0, cut: 0, temperature: 800, boost: 0 };
  private slope: LiveControl = { rpm: 0, amp: 0, cut: 0, temperature: 0, boost: 0 };
  private left = 0;

  constructor(private readonly voice: LiveVoice, readonly sampleRate: number, private readonly raw = false) {
    this.cylinders = voice.offsets.length;
    this.angle = Float64Array.from(voice.offsets, (o) => (((-o % 720) + 720) % 720));
    this.pulse = Int32Array.from(voice.offsets, (o) => Math.floor(-o / 720));
    this.gain = new Float64Array(this.cylinders);
    this.decided = new Uint8Array(this.cylinders);
    for (let c = 0; c < this.cylinders; c++) this.decide(c);
    // Room for the finest rate.
    const R = this.sampleRate * this.over;
    this.primaries = voice.offsets.map(() => new Pipe(voice.primaryArea, voice.primaryLength, R, this.t));
    this.tail = new Pipe(voice.tailArea, TAIL_LENGTH, R, this.t);
  }

  /**
   * Internal oversampling: 2 as the other sounds, 1 for a device that does not keep up. The pipes
   * keep times, not samples, so what is in them goes on at the new rate and the change is not heard.
   */
  quality(over: 1 | 2) {
    if (over === this.over) return;
    // The silencer remembers its last two samples: from now on they are this much further apart, or closer.
    const f = this.over / over;
    this.over = over;
    this.x2 = this.x1 + (this.x2 - this.x1) * f;
    this.y2 = this.y1 + (this.y2 - this.y1) * f;
    this.sinceTune = 1e9;
  }

  /** Go to these controls over a time, s (the first ones, at once). */
  set(c: LiveControl, seconds: number) {
    const n = Math.max(Math.round(seconds * this.sampleRate), 0);
    this.left = n;
    if (n === 0) { this.now = { ...c }; return; }
    for (const k of ['rpm', 'amp', 'cut', 'temperature', 'boost'] as const) this.slope[k] = (c[k] - this.now[k]) / n;
  }

  /** Run unheard, so that the pipes are full and the level is known before the sound comes in. */
  prime(seconds: number) {
    const block = new Float32Array(1024);
    let sum = 0, n = 0;
    for (let k = 0; k < (seconds * this.sampleRate) / block.length; k++) {
      this.render(block, true);
      if (k > 1) for (const x of block) { sum += x * x; n++; }
    }
    this.level = n ? sum / n : 0;
  }

  private decide(c: number) {
    const p = this.pulse[c];
    const fuel = this.now.cut > 0 && (hash(c + 101, p) + 1) / 2 < this.now.cut ? MOTORING_PULSE : 1;
    this.gain[c] = (1 + CYLINDER_BIAS * hash(c, -1)) * (1 + PULSE_VARIATION * hash(c, p)) * fuel;
    this.decided[c] = 1;
  }

  /** The next samples. `bare`: before the level is compressed, without the whistle. */
  render(out: Float32Array, bare = this.raw) {
    const { voice: v, now, slope, over } = this;
    const n = v.rpms.length;
    const nA = v.shapes[0].length;
    const R = this.sampleRate * over, dt = 1 / R;
    const aMean = 1 - Math.exp((-2 * Math.PI * 5) / R), aHousing = 1 - Math.exp((-2 * Math.PI * TURBINE_CUTOFF) / R);
    const aRad = 1 - Math.exp((-2 * Math.PI * v.corner) / R);
    const aLevel = 1 - Math.exp(-1 / (LEVEL_TIME * this.sampleRate));
    for (let i = 0; i < out.length; i++) {
      if (this.left > 0) {
        this.left--;
        now.rpm += slope.rpm; now.amp += slope.amp; now.cut += slope.cut; now.temperature += slope.temperature; now.boost += slope.boost;
      }
      let a = 0;
      while (a < n - 2 && v.rpms[a + 1] <= now.rpm) a++;
      const b = Math.min(a + 1, n - 1);
      const w = b === a ? 0 : Math.min(Math.max((now.rpm - v.rpms[a]) / (v.rpms[b] - v.rpms[a]), 0), 1);
      const sa = v.shapes[a], sb = v.shapes[b];
      const c0 = Math.sqrt(GAMMA_EXHAUST * R_GAS * Math.max(now.temperature, COLDEST));
      let sum = 0;
      for (let o = 0; o < over; o++) {
        this.t += dt;
        let merged = 0;
        for (let c = 0; c < this.cylinders; c++) {
          let x = this.angle[c] + now.rpm * 6 * dt;
          if (x >= 720) { x -= 720; this.pulse[c]++; this.decided[c] = 0; }
          if (x >= DECIDE && !this.decided[c]) this.decide(c);
          this.angle[c] = x;
          const y = (x / 720) * nA;
          const i0 = Math.floor(y) % nA, i1 = i0 + 1 === nA ? 0 : i0 + 1, f = y - Math.floor(y);
          const va = sa[i0] + (sa[i1] - sa[i0]) * f, vb = sb[i0] + (sb[i1] - sb[i0]) * f;
          merged += this.primaries[c].step(this.t, now.amp * this.gain[c] * (va + (vb - va) * w), c0);
        }
        if (v.turbo) {
          this.mean += aMean * (merged - this.mean);
          this.housing += aHousing * (merged - this.mean - this.housing);
          merged = this.mean + TURBINE_TRANSMISSION * this.housing;
        }
        const tail = this.tail.step(this.t, merged, c0);
        this.radiated += aRad * ((tail - this.tailWas) * R - this.radiated);
        this.tailWas = tail;
        let y0 = this.radiated;
        if (v.silencer) {
          if (this.sinceTune++ >= 32) this.tune(R);
          const x0 = y0;
          y0 = this.b0 * (x0 + this.x2) + this.b1 * this.x1 - this.a1 * this.y1 - this.a2 * this.y2;
          this.x2 = this.x1; this.x1 = x0; this.y2 = this.y1; this.y1 = y0;
        }
        sum += y0;
      }
      let s = sum / over;
      if (!bare) {
        const e = Math.sqrt(this.level);
        if (v.turbo) {
          const full = v.boost[a] + (v.boost[b] - v.boost[a]) * w;
          // The shaft speed goes roughly with the square root of the pressure it makes.
          const shaft = full > 0 ? (v.shaft[a] + (v.shaft[b] - v.shaft[a]) * w) * Math.sqrt(Math.min(Math.max(now.boost, 0) / full, 1.5)) : 0;
          const f1 = shaft / 60;
          this.shaftPhase = (this.shaftPhase + f1 / this.sampleRate) % 1;
          this.bladePhase = (this.bladePhase + (f1 * COMPRESSOR_BLADES) / this.sampleRate) % 1;
          let whistle = 0.3 * Math.sin(2 * Math.PI * this.shaftPhase);
          if (f1 * COMPRESSOR_BLADES < 0.45 * this.sampleRate) whistle += Math.sin(2 * Math.PI * this.bladePhase);
          s += WHISTLE_PER_BAR * Math.min(Math.max(now.boost, 0) / 1e5, 1.5) * e * whistle;
        }
        this.level += aLevel * (s * s - this.level);
        const l = Math.sqrt(this.level) || 1e-12;
        s *= playbackGain(l) / l;
      }
      out[i] = s;
    }
  }

  /** The silencer's low-pass follows the engine speed (RBJ biquad, Q 0.7). */
  private tune(R: number) {
    this.sinceTune = 1;
    const f0 = Math.min(600 + this.now.rpm * 0.35, 4000);
    const wc = (2 * Math.PI * f0) / R, alpha = Math.sin(wc) / (2 * 0.7), cw = Math.cos(wc), a0 = 1 + alpha;
    this.b0 = (1 - cw) / 2 / a0;
    this.b1 = (1 - cw) / a0;
    this.a1 = (-2 * cw) / a0;
    this.a2 = (1 - alpha) / a0;
  }
}
