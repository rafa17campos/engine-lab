/** The page's end of the live sound: the audio context, the worklet and the volume. */
import { MASTER_GAIN, softLimiter } from '../sound';
import type { LiveControl, LiveVoice } from './liveSynth';
import type { FromWorklet, ToWorklet } from './liveWorklet';
import workletUrl from './liveWorklet.ts?worker&url';

export class LiveAudio {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private volume: GainNode | null = null;
  private pausing = 0;
  private opening: Promise<boolean> | null = null;
  /** Last report of the audio thread: share of its time it needs, and its oversampling. */
  report: FromWorklet | null = null;

  /** Told once if the device cannot keep up: the sound is off from then on. */
  constructor(private readonly onTooSlow: () => void) {}

  /** Browsers without an audio worklet (or a page not served securely) have no live sound. */
  static get supported(): boolean {
    return typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined';
  }

  /** From a click or a key: browsers only let sound start then. */
  open(): Promise<boolean> {
    this.opening ??= (async () => {
      try {
        const ctx = new AudioContext({ latencyHint: 'interactive' });
        this.ctx = ctx;
        await ctx.audioWorklet.addModule(workletUrl);
        if (this.ctx !== ctx) return false;
        const node = new AudioWorkletNode(ctx, 'live-engine', { numberOfInputs: 0, outputChannelCount: [1] });
        this.node = node;
        this.volume = ctx.createGain();
        this.volume.gain.value = 0;
        node.connect(softLimiter(ctx)).connect(this.volume).connect(ctx.destination);
        node.port.onmessage = (ev: MessageEvent<FromWorklet>) => {
          this.report = ev.data;
          if (!ev.data.tooSlow) return;
          this.close();
          this.onTooSlow();
        };
        return true;
      } catch (err) {
        console.warn('live sound unavailable', err);
        return false;
      }
    })();
    return this.opening;
  }

  private post(m: ToWorklet) { this.node?.port.postMessage(m); }

  /** Another engine's voice, from the state it is in. */
  voice(voice: LiveVoice, control: LiveControl) { this.post({ voice, control }); }

  /** Where the engine is now; the sound gets there over `over` s (a frame). */
  set(control: LiveControl, over: number) { this.post({ control, over }); }

  /** Fade in (slowly the first time) and out; silent, the audio thread rests. */
  play(fade = 0.05) {
    const { ctx, volume } = this;
    if (!ctx || !volume) return;
    window.clearTimeout(this.pausing);
    void ctx.resume();
    volume.gain.cancelScheduledValues(ctx.currentTime);
    volume.gain.setTargetAtTime(MASTER_GAIN, ctx.currentTime, fade);
  }

  pause() {
    const { ctx, volume } = this;
    if (!ctx || !volume) return;
    window.clearTimeout(this.pausing);
    volume.gain.cancelScheduledValues(ctx.currentTime);
    volume.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
    this.pausing = window.setTimeout(() => void ctx.suspend(), 250);
  }

  close() {
    window.clearTimeout(this.pausing);
    if (this.node) this.node.port.onmessage = null;
    this.node?.disconnect();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.node = null;
    this.volume = null;
    this.opening = null;
  }
}
