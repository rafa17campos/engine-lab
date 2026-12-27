/** How fast a key moves a pedal and a finger's pedal follows the finger, full travels per second. */
const KEY_PRESS = 4, KEY_LIFT = 8, FINGER = 20;
/** How far the arrows, and Page Up and Down, move a pedal that has the focus. */
const NUDGE = 0.1, NUDGE_FAR = 0.3;

export type Pedal = 'gas' | 'brake';
const PEDALS = ['gas', 'brake'] as const;
const KEYS: Record<Pedal, Set<string>> = { gas: new Set(['ArrowUp', 'KeyW']), brake: new Set(['ArrowDown', 'KeyS']) };
const TENTHS = /^(?:Digit|Numpad)([1-9])$/;

/** The accelerator's keys that press it fully. */
export const isGas = (code: string) => KEYS.gas.has(code);

/**
 * The live panel's two pedals: what each is asked for, by a finger, by the keys held or by its own slider,
 * and where it is, 0 to 1. A slider stays where it is left, so whatever else drives, or stops the car,
 * lets go of it.
 */
export class Pedals {
  gas = 0;
  brake = 0;
  private fingers: Partial<Record<Pedal, { id: number; at: number }>> = {};
  private keys = new Set<string>();
  private left: Record<Pedal, number> = { gas: 0, brake: 0 };

  /** A key of the panel comes down; false if it is none of the pedals'. */
  keyDown(code: string): boolean {
    if (!PEDALS.some((k) => KEYS[k].has(code)) && !TENTHS.test(code)) return false;
    this.letGo();
    this.keys.add(code);
    return true;
  }
  keyUp(code: string): void { this.keys.delete(code); }

  /** A finger comes down on a pedal, or moves. */
  press(k: Pedal, id: number, at: number): void {
    if (!this.pressedBy(k, id)) this.letGo();
    this.fingers[k] = { id, at };
  }
  pressedBy(k: Pedal, id: number): boolean { return this.fingers[k]?.id === id; }
  lift(k: Pedal, id: number): void { if (this.pressedBy(k, id)) delete this.fingers[k]; }

  /** Where a key would leave the slider of a pedal; null if it is not one of a slider's. The space bar moves nothing, nor the page. */
  slid(k: Pedal, code: string): number | null {
    const at = this.left[k];
    const to = ({ ArrowUp: at + NUDGE, ArrowRight: at + NUDGE, ArrowDown: at - NUDGE, ArrowLeft: at - NUDGE, PageUp: at + NUDGE_FAR, PageDown: at - NUDGE_FAR, Home: 0, End: 1, Space: at } as Record<string, number>)[code];
    return to === undefined ? null : Math.min(Math.max(Math.round(to * 100) / 100, 0), 1);
  }
  slide(k: Pedal, to: number): void { this.left[k] = to; }

  private letGo(): void { this.left = { gas: 0, brake: 0 }; }

  /** The car stops: nothing is asked of them, and they come up at once. */
  release(): void {
    this.keys.clear();
    this.fingers = {};
    this.letGo();
    this.gas = this.brake = 0;
  }

  /** The car starts over: only what a hand still holds down stays down. */
  restart(): void {
    this.letGo();
    for (const k of PEDALS) this[k] = this.asked(k);
  }

  /** `dt` seconds on their way to what is asked. */
  step(dt: number): void {
    for (const k of PEDALS) {
      const goal = this.asked(k), rate = this.fingers[k] ? FINGER : goal > this[k] ? KEY_PRESS : KEY_LIFT;
      this[k] += Math.min(Math.max(goal - this[k], -rate * dt), rate * dt);
    }
  }

  private asked(k: Pedal): number {
    const finger = this.fingers[k];
    if (finger) return finger.at;
    let held = this.left[k];
    for (const code of this.keys) {
      if (KEYS[k].has(code)) return 1;
      if (k === 'gas') held = Math.max(held, Number(TENTHS.exec(code)?.[1] ?? 0) / 10);
    }
    return held;
  }
}
