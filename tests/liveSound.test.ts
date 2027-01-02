import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { LiveAudio } from '../src/ui/live/liveAudio';
import { LiveControl, LiveSynth, liveVoice } from '../src/ui/live/liveSynth';
import { LIGHT, type Load, nextLoad } from '../src/ui/live/load';
import { EngineSound, SoundPoint, synthesize } from '../src/ui/sound';

const RATE = 48000;

/** Made-up exhaust pulses: a sharp blowdown and a hump as the piston pushes the rest out. */
function points(e: EngineConfig): SoundPoint[] {
  const limit = e.ecu!.revLimit;
  return [0.15, 0.4, 0.7, 1].map((x) => ({
    rpm: Math.round(x * limit),
    exhaustFlow: Array.from({ length: 720 }, (_, d) => (d > 135 && d < 370 ? 0.05 * Math.exp(-(((d - 160) / 14) ** 2)) + 0.02 * Math.exp(-(((d - 270) / 45) ** 2)) : 0)),
    exhaustTemperature: 900 + 200 * x,
    turboSpeed: e.turbo?.enabled ? 180000 * x : 0,
    boost: e.turbo?.enabled ? 0.9e5 : 0,
  }));
}
const at = (rpm: number, more: Partial<LiveControl> = {}): LiveControl => ({ rpm, amp: 1, cut: 0, temperature: 1000, boost: 0.8e5, ...more });
const rms = (v: ArrayLike<number>, from = 0, to = v.length) => { let s = 0; for (let i = from; i < to; i++) s += v[i] * v[i]; return Math.sqrt(s / (to - from)); };
function made(id: string, c: LiveControl, raw = false) {
  const e = cloneConfig(PRESETS[id]);
  const s = new LiveSynth(liveVoice(points(e), e), RATE, raw);
  s.set(c, 0);
  s.prime(0.3);
  return { e, s };
}
/** How alike a signal is to itself a lag later, −1 to 1. */
function likeness(v: Float32Array, lag: number): number {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i + lag < v.length; i++) { ab += v[i] * v[i + lag]; aa += v[i] ** 2; bb += v[i + lag] ** 2; }
  return ab / Math.sqrt(aa * bb);
}

describe('live sound', () => {
  it('is the same synthesis as the other sounds', () => {
    for (const id of ['vw_15etsi', 'yamaha_sr500', 'cosworth_ca2006']) {
      const rpm = 0.5 * PRESETS[id].ecu!.revLimit;
      const e = cloneConfig(PRESETS[id]);
      const c = at(rpm, { amp: 0.6, boost: 0 });
      const seconds = 1;
      const ref = synthesize(points(e), e, { duration: seconds, continuous: { theta0: 0 }, rpm: () => rpm, amp: () => c.amp, exhaustTemperature: () => c.temperature, turbo: () => [0, 0] }, RATE, true).samples;
      const s = new LiveSynth(liveVoice(points(e), e), RATE, true);
      s.set(c, 0);
      const live = new Float32Array(ref.length + 2400);
      s.render(live);
      // The live one carries the time the gas takes down the pipes: line them up.
      let best = 0;
      for (let lag = 0; lag < 600; lag++) {
        let ab = 0, aa = 0, bb = 0;
        for (let i = 9600; i < 38400; i++) { ab += ref[i] * live[i + lag]; aa += ref[i] ** 2; bb += live[i + lag] ** 2; }
        best = Math.max(best, ab / Math.sqrt(aa * bb));
      }
      expect(best, id).toBeGreaterThan(0.99);
      expect(rms(live, 9600, 38400) / rms(ref, 9600, 38400)).toBeCloseTo(1, 1);
    }
  });

  it('comes out the same whatever the size of the blocks: the joins are not there', () => {
    const go = (block: number) => {
      const { s } = made('vw_15etsi', at(2500));
      const out = new Float32Array(12288);
      s.set(at(4000), 12288 / RATE);
      for (let i = 0; i < out.length; i += block) s.render(out.subarray(i, i + block));
      return out;
    };
    expect(go(128)).toEqual(go(4096));
  });

  it('turning over at the firing frequency of the engine speed', () => {
    for (const [id, share] of [['mazda_skyactiv_20', 0.4], ['yamaha_sr500', 0.6], ['cosworth_ca2006', 0.7]] as const) {
      const rpm = share * PRESETS[id].ecu!.revLimit;
      const { e, s } = made(id, at(rpm));
      const out = new Float32Array(RATE);
      s.render(out);
      const firing = (rpm / 120) * e.cylinders.count;
      // It repeats every firing, and not half way between two.
      const lag = RATE / firing;
      let best = Math.floor(lag * 0.7);
      for (let l = best + 1; l <= Math.ceil(lag * 1.3); l++) if (likeness(out, l) > likeness(out, best)) best = l;
      expect(Math.abs(best / lag - 1), `${id}: ${RATE / best} Hz, firing ${firing} Hz`).toBeLessThan(0.02 + 1 / lag);
      expect(likeness(out, best)).toBeGreaterThan(0.7);
    }
  });

  it('follows the pedal: quieter with less air, quieter still with the fuel cut, and within a few ms', () => {
    const level = (c: LiveControl) => { const { s } = made('mazda_skyactiv_20', c); const out = new Float32Array(RATE); s.render(out); return rms(out); };
    const full = level(at(3000)), half = level(at(3000, { amp: 0.4 })), cut = level(at(3000, { amp: 0.4, cut: 1 }));
    expect(half).toBeLessThan(0.85 * full);
    expect(cut).toBeLessThan(0.7 * half);
    const { s } = made('mazda_skyactiv_20', at(3000, { amp: 0.15 }), true);
    const before = new Float32Array(4800), after = new Float32Array(4800);
    s.render(before);
    s.set(at(3000), 1 / 60);
    s.render(after);
    // 40 ms after the pedal it is at its new level: 17 ms of ramp and the pipes.
    expect(rms(after, 1920) / rms(before)).toBeGreaterThan(4);
  });

  it('no clicks or NaN through a drive: steps in every control, limiter, silence', () => {
    for (const id of ['vw_15etsi', 'honda_ra121e', 'yamaha_sr500']) {
      const limit = PRESETS[id].ecu!.revLimit;
      const { s } = made(id, at(0.15 * limit, { amp: 0.1 }));
      const block = new Float32Array(800);
      let last = 0, jump = 0, top = 0, bad = 0;
      // Energy of each third.
      const heard = [0, 0, 0];
      for (let k = 0; k < 900; k++) {
        // The last third as on a device that does not keep up.
        if (k === 600) s.quality(1);
        const x = Math.abs(Math.sin(k * 0.05));
        s.set(at((0.13 + 0.89 * x) * limit, { amp: k % 40 < 20 ? 1 : 0.05, cut: k % 90 > 70 ? 0.5 : k % 40 > 30 ? 1 : 0, temperature: 600 + 700 * x, boost: 1.4e5 * x }), 1 / 60);
        s.render(block);
        heard[Math.floor(k / 300)] += rms(block) ** 2;
        for (const v of block) {
          if (!Number.isFinite(v)) bad++;
          jump = Math.max(jump, Math.abs(v - last));
          top = Math.max(top, Math.abs(v));
          last = v;
        }
      }
      expect(bad, id).toBe(0);
      // A click would be a jump of the size of the signal itself.
      expect(jump / top, id).toBeLessThan(0.75);
      expect(Math.abs(Math.log2(heard[2] / heard[1])), `${id} ${heard}`).toBeLessThan(1);
    }
  });

  it('dropping the oversampling on a slow device is not heard', () => {
    for (const id of ['vw_15etsi', 'honda_ra121e', 'yamaha_sr500']) {
      // From the last sample before the change on.
      const go = (over: 1 | 2) => {
        const { s } = made(id, at(0.5 * PRESETS[id].ecu!.revLimit));
        s.render(new Float32Array(4799));
        const out = new Float32Array(4801);
        s.render(out.subarray(0, 1));
        s.quality(over);
        s.render(out.subarray(1));
        return out;
      };
      const fine = go(2), coarse = go(1);
      const apart = (from: number, to: number) => rms(fine.map((x, i) => x - coarse[i]), from, to) / rms(fine);
      // The coarser one is a little different for good; the change itself adds nothing to that.
      expect(apart(2400, 4800), id).toBeLessThan(0.05);
      expect(apart(0, 240), id).toBeLessThan(0.06);
      // A click is a jump from one sample to the next: the first one, over the change, included.
      const jumps = (v: Float32Array) => v.map((x, i) => x - (i ? v[i - 1] : 0)).slice(1);
      const most = (v: Float32Array) => v.reduce((a, x) => Math.max(a, Math.abs(x)), 0);
      const smooth = jumps(fine), changed = jumps(coarse), extra = changed.map((x, i) => x - smooth[i]);
      expect(most(changed.subarray(0, 480)) / most(smooth), id).toBeLessThan(1.15);
      expect(most(extra.subarray(0, 240)), id).toBeLessThan(1.5 * most(extra.subarray(2400)));
    }
  });
});

describe('whether the device keeps up', () => {
  const after = (loads: number[]) => loads.reduce(nextLoad, LIGHT as Load);

  it('past half of its time it does with less oversampling, for good', () => {
    expect(after([0.1, 0.49, 0.3])).toEqual(LIGHT);
    expect(after([0.6])).toEqual({ over: 1, slow: 0, tooSlow: false });
    expect(after([0.6, 0.3, 0.1])).toEqual({ over: 1, slow: 0, tooSlow: false });
  });

  it('gives up after four checks in a row that are too slow all the same, and not for fewer', () => {
    // The first one still has something to give.
    expect(after([0.9, 0.9, 0.9, 0.9])).toEqual({ over: 1, slow: 3, tooSlow: false });
    expect(after([0.9, 0.9, 0.9, 0.9, 0.9])).toEqual({ over: 1, slow: 4, tooSlow: true });
    // Some other program for a moment: it starts counting again.
    expect(after([0.9, 0.9, 0.9, 0.9, 0.6, 0.9, 0.9, 0.9]).tooSlow).toBe(false);
    expect(after([0.6, 0.65, 0.65, 0.65, 0.65, 0.65]).tooSlow).toBe(false);
  });
});

/**
 * An audio context that only keeps its state. As in a browser, resuming and suspending take a moment
 * (`slow`: more, as a sound card waking up), and suspending one that is not running yet does nothing.
 */
class Context {
  static last: Context;
  static made: Context[] = [];
  state = 'running';
  currentTime = 0;
  sampleRate = 8000;
  sources: { stopped: boolean; onended?: () => void }[] = [];
  closed = false;
  destination = {};
  constructor() { Context.last = this; Context.made.push(this); }
  async close() { this.closed = true; }
  static slow = 1;
  async resume() { for (let i = 0; i < Context.slow; i++) await null; this.state = 'running'; }
  async suspend() { const ran = this.state === 'running'; await null; await null; if (ran) this.state = 'suspended'; }
  private node = () => { const n = { gain: { value: 0, cancelScheduledValues() {}, setTargetAtTime() {} }, connect: (to: unknown) => to }; return n; };
  createGain = this.node;
  createWaveShaper = this.node;
  createDynamicsCompressor = this.node;
  createBuffer = (_c: number, n: number) => { const d = new Float32Array(n); return { getChannelData: () => d }; };
  createBufferSource = () => { const s = { stopped: false, connect() {}, start() {}, stop() { s.stopped = true; } }; this.sources.push(s); return s; };
}
const settled = () => new Promise((r) => setTimeout(r, 5));

describe('the app\'s own sound while driving', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const e = cloneConfig(PRESETS.vw_15etsi);
  const p = points(e);

  it('stays silent whatever is asked of it, and then goes on', async () => {
    vi.stubGlobal('AudioContext', Context);
    const s = new EngineSound();
    s.play(p[1], e);
    await settled();
    expect(Context.last.state).toBe('running');
    s.hush(true);
    await settled();
    expect(Context.last.state).toBe('suspended');
    // A new result while driving.
    s.play(p[2], e);
    await settled();
    expect(Context.last.state).toBe('suspended');
    s.hush(false);
    await settled();
    expect(Context.last.state).toBe('running');
    // Back before the suspension has got anywhere.
    s.hush(true);
    s.hush(false);
    await settled();
    expect(Context.last.state).toBe('running');
    // And the other way round: hushed again before the sound has come back.
    s.hush(true);
    await settled();
    Context.slow = 6;
    s.hush(false);
    await null;
    s.hush(true);
    await settled();
    Context.slow = 1;
    expect(Context.last.state).toBe('suspended');
  });

  it('is silent from the start if it is first asked for while driving', async () => {
    vi.stubGlobal('AudioContext', Context);
    const s = new EngineSound();
    s.hush(true);
    s.play(p[1], e);
    await settled();
    expect(Context.last.state).toBe('suspended');
  });

  it('a run being played is over when the driving starts, not left for the next pause', async () => {
    vi.stubGlobal('AudioContext', Context);
    const s = new EngineSound();
    let ended = 0;
    s.playSequence([p[1], p[2]], [0, 0.05], 0.1, e, () => { ended++; });
    s.hush(true);
    expect(ended).toBe(1);
    expect(Context.last.sources[0].stopped).toBe(true);
    expect(s.clipTime()).toBeNull();
    s.hush(false);
    await settled();
    expect(Context.last.sources).toHaveLength(1);
    expect(ended).toBe(1);
  });

  for (const first of ['pull', 'run']) {
    it(`a ${first} whose place another takes ends, for whoever asked for it, and the steady sound waits for the last`, () => {
      vi.stubGlobal('AudioContext', Context);
      const s = new EngineSound(), ended: string[] = [];
      const pull = () => s.playPull([p[1], p[2]], e, () => ended.push('pull'));
      const run = () => s.playSequence([p[1], p[2]], [0, 0.05], 0.1, e, () => ended.push('run'));
      const second = first === 'pull' ? 'run' : 'pull';
      s.play(p[1], e);
      for (const play of first === 'pull' ? [pull, run] : [run, pull]) play();
      expect(ended).toEqual([first]);
      // Where the one being heard is, and not the one before.
      expect([s.clipTime(), s.pullPosition()].map((at) => at !== null)).toEqual([second === 'run', second === 'pull']);
      const { sources } = Context.last;
      expect(sources.map((x) => x.stopped)).toEqual([true, true, false]);
      sources[2].onended!();
      expect(ended).toEqual([first, second]);
      expect(sources).toHaveLength(4);
    });
  }
});

describe('opening and closing the live sound', () => {
  /** What the page waits for while the worklet loads, and the thread's end of its port. */
  let load: { ok: () => void; fail: () => void };
  let port: { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: (m: unknown) => void };
  /** A browser with an audio worklet; `refuse`: how many contexts it does not give first. */
  function browser(refuse = 0) {
    Context.made = [];
    class WorkletContext extends Context {
      constructor() {
        super();
        if (refuse-- > 0) { Context.made.pop(); throw new Error('no audio device'); }
      }
      audioWorklet = { addModule: () => new Promise<void>((ok, fail) => { load = { ok, fail: () => fail(new Error('not loaded')) }; }) };
    }
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('AudioContext', WorkletContext);
    vi.stubGlobal('AudioWorkletNode', class {
      port = port = { onmessage: null, postMessage() {} };
      connect(to: unknown) { return to; }
      disconnect() {}
    });
  }
  /** Everything that only waits for something else to end. */
  const rest = async () => { for (let i = 0; i < 20; i++) await null; };
  const opened = async (a: LiveAudio) => { const ok = a.open(); load.ok(); expect(await ok).toBe(true); a.play(); await rest(); };

  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('paused while it opens, it opens at rest and plays when asked again', async () => {
    browser();
    const a = new LiveAudio(() => {});
    const ok = a.open();
    a.pause();
    await rest();
    expect(Context.last.state).toBe('suspended');
    load.ok();
    expect(await ok).toBe(true);
    await rest();
    expect(Context.last.state).toBe('suspended');
    expect(await a.open()).toBe(true);
    a.play();
    await rest();
    expect(Context.last.state).toBe('running');
    expect(Context.made).toHaveLength(1);
  });

  it('started again before the pause has got anywhere, it goes on', async () => {
    browser();
    const a = new LiveAudio(() => {});
    await opened(a);
    a.pause();
    vi.advanceTimersByTime(300);
    // The suspension is asked for and has not landed.
    expect(Context.last.state).toBe('running');
    void a.open();
    await rest();
    expect(Context.last.state).toBe('running');
    // During the fade: it is not even asked for.
    a.pause();
    vi.advanceTimersByTime(100);
    void a.open();
    vi.advanceTimersByTime(1000);
    await rest();
    expect(Context.last.state).toBe('running');
    // And a pause that is left alone does land.
    a.pause();
    vi.advanceTimersByTime(300);
    await rest();
    expect(Context.last.state).toBe('suspended');
  });

  it('paused before the start has got anywhere, it ends at rest', async () => {
    browser();
    const a = new LiveAudio(() => {});
    await opened(a);
    a.pause();
    vi.advanceTimersByTime(300);
    await rest();
    expect(Context.last.state).toBe('suspended');
    // A sound card that takes longer to wake up than the pause to come.
    Context.slow = 10;
    void a.open();
    await null;
    a.pause();
    vi.advanceTimersByTime(300);
    await rest();
    await rest();
    Context.slow = 1;
    expect(Context.last.state).toBe('suspended');
  });

  it('too slow, it closes and says so; asked again it opens another', async () => {
    browser();
    let told = 0;
    const a = new LiveAudio(() => { told++; });
    await opened(a);
    const first = Context.last;
    port.onmessage!({ data: { load: 0.6, over: 1, tooSlow: false } });
    expect(told).toBe(0);
    port.onmessage!({ data: { load: 0.9, over: 1, tooSlow: true } });
    expect(told).toBe(1);
    expect(first.closed).toBe(true);
    await opened(a);
    expect(Context.made).toHaveLength(2);
    expect(Context.last.closed).toBe(false);
    expect(Context.last.state).toBe('running');
  });

  it('a browser that refuses it at once or fails to load it can be asked again', async () => {
    browser(1);
    const a = new LiveAudio(() => {});
    expect(await a.open()).toBe(false);
    expect(Context.made).toHaveLength(0);
    const second = a.open();
    load.fail();
    expect(await second).toBe(false);
    expect(Context.last.closed).toBe(true);
    await opened(a);
    expect(Context.made).toHaveLength(2);
    expect(Context.last.state).toBe('running');
  });
});
