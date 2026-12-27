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
  /** The page wants it running. */
  private wanted = false;
  /** Last report of the audio thread: share of its time it needs, and its oversampling. */
  report: FromWorklet | null = null;

  /** Told if the device cannot keep up: the sound is closed then, and `open` tries again. */
  constructor(private readonly onTooSlow: () => void) {}

  /** Browsers without an audio worklet (or a page not served securely) have no live sound. */
  static get supported(): boolean {
    return typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined';
  }

  /**
   * From a click, a key or a finger lifted, and every time: browsers only let sound start inside
   * one of those (a finger coming down is not enough), so it is asked for here, before any wait.
   */
  open(): Promise<boolean> {
    window.clearTimeout(this.pausing);
    this.wanted = true;
    if (!this.opening) {
      const opening = this.make();
      this.opening = opening;
      // One that failed is not kept: the next time it is tried again.
      void opening.then((ok) => { if (!ok && this.opening === opening) this.opening = null; });
    }
    if (this.ctx) this.settle(this.ctx);
    return this.opening;
  }

  private async make(): Promise<boolean> {
    let ctx: AudioContext | null = null;
    try {
      ctx = this.ctx = new AudioContext({ latencyHint: 'interactive' });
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
      if (this.ctx === ctx) this.close();
      return false;
    }
  }

  private post(m: ToWorklet) { this.node?.port.postMessage(m); }

  /** Another engine's voice, from the state it is in. */
  voice(voice: LiveVoice, control: LiveControl) { this.post({ voice, control }); }

  /** Where the engine is now; the sound gets there over `over` s (a frame). A thread at rest is not told: it would only pile up. */
  set(control: LiveControl, over: number) { if (this.ctx?.state === 'running') this.post({ control, over }); }

  /** Fade in (slowly the first time) and out; silent, the audio thread rests. */
  play(fade = 0.05) {
    const { ctx, volume } = this;
    if (!ctx || !volume) return;
    window.clearTimeout(this.pausing);
    this.wanted = true;
    this.settle(ctx);
    volume.gain.cancelScheduledValues(ctx.currentTime);
    volume.gain.setTargetAtTime(MASTER_GAIN, ctx.currentTime, fade);
  }

  pause() {
    const { ctx, volume } = this;
    this.wanted = false;
    if (!ctx) return;
    window.clearTimeout(this.pausing);
    // Still opening: nothing is heard yet.
    if (!volume) { this.settle(ctx); return; }
    volume.gain.cancelScheduledValues(ctx.currentTime);
    volume.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
    this.pausing = window.setTimeout(() => this.settle(ctx), 250);
  }

  /**
   * Running or at rest, as the page wants it. Both take a while, and one asked for before the other
   * has landed may do nothing: once there, it looks again. (Closed meanwhile, it ends in an error.)
   */
  private settle(ctx: AudioContext) {
    const { wanted } = this;
    (wanted ? ctx.resume() : ctx.suspend()).then(() => { if (this.ctx === ctx && this.wanted !== wanted) this.settle(ctx); }).catch(() => {});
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
