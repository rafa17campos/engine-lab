/**
 * The audio thread's end of real-time driving: a LiveSynth fed with the engine's state a few tens
 * of times a second. It watches how much of its time it needs: past half of it, it drops the
 * oversampling; if for several seconds that is not enough either it says so, and the page turns the
 * sound off (one slow second is some other program, not the device).
 */
import { LiveControl, LiveSynth, LiveVoice } from './liveSynth';

export type ToWorklet = { voice: LiveVoice; control: LiveControl } | { control: LiveControl; over: number };
export type FromWorklet = { load: number; over: number; tooSlow: boolean };

declare const sampleRate: number;
declare const registerProcessor: (name: string, p: unknown) => void;
declare const AudioWorkletProcessor: new () => { port: MessagePort };

/** Time between load checks, s of sound, and the shares of real time that call for less. */
const CHECK = 1, HEAVY = 0.5, TOO_HEAVY = 0.7;
/** Checks in a row past the last one before giving up. */
const PATIENCE = 4;

class LiveProcessor extends AudioWorkletProcessor {
  private synth: LiveSynth | null = null;
  private spent = 0;
  private made = 0;
  private over: 1 | 2 = 2;
  private slow = 0;

  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent<ToWorklet>) => {
      const m = ev.data;
      if ('voice' in m) {
        this.synth = new LiveSynth(m.voice, sampleRate);
        this.synth.quality(this.over);
        this.synth.set(m.control, 0);
        this.synth.prime(0.3);
        this.spent = this.made = 0;
      } else this.synth?.set(m.control, m.over);
    };
  }

  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]?.[0];
    if (!out || !this.synth) return true;
    // Whole milliseconds are all the clock this thread has; over a second they average out.
    const t0 = Date.now();
    this.synth.render(out);
    this.spent += Date.now() - t0;
    this.made += out.length;
    if (this.made >= CHECK * sampleRate) {
      const load = this.spent / 1000 / (this.made / sampleRate);
      this.slow = this.over === 1 && load > TOO_HEAVY ? this.slow + 1 : 0;
      const tooSlow = this.slow >= PATIENCE;
      if (this.over === 2 && load > HEAVY) this.synth.quality((this.over = 1));
      this.port.postMessage({ load, over: this.over, tooSlow } satisfies FromWorklet);
      this.spent = this.made = 0;
    }
    return true;
  }
}

registerProcessor('live-engine', LiveProcessor);
