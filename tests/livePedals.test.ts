import { describe, expect, it } from 'vitest';
import { type Pedal, Pedals } from '../src/ui/live/pedals';

/** Where both end up, given time to get there. */
const settled = (p: Pedals) => { p.step(5); return [p.gas, p.brake]; };
/** Keys pressed on a pedal that has the focus. */
const slide = (p: Pedals, k: Pedal, ...codes: string[]) => { for (const c of codes) p.slide(k, p.slid(k, c)!); };

describe('the pedals of the live panel', () => {
  it('follow the keys while they are held, at the pace of a foot', () => {
    const p = new Pedals();
    expect(p.keyDown('KeyR')).toBe(false);
    expect(p.keyDown('ArrowUp')).toBe(true);
    p.step(0.1);
    expect(p.gas).toBeCloseTo(0.4, 9);
    expect(settled(p)).toEqual([1, 0]);
    p.keyUp('ArrowUp');
    p.step(0.05);
    expect(p.gas).toBeCloseTo(0.6, 9);
    expect(settled(p)).toEqual([0, 0]);
    // Tenths of the accelerator, and the brake with the other hand.
    for (const c of ['Digit3', 'Numpad6', 'KeyS']) p.keyDown(c);
    expect(settled(p)).toEqual([0.6, 1]);
    p.keyDown('KeyW');
    expect(settled(p)).toEqual([1, 1]);
  });

  it('have a slider each, which stays where it is left', () => {
    const p = new Pedals();
    slide(p, 'gas', 'ArrowUp', 'ArrowRight', 'PageUp', 'ArrowDown');
    slide(p, 'brake', 'ArrowUp');
    expect(settled(p)).toEqual([0.4, 0.1]);
    slide(p, 'gas', 'Space');
    expect(settled(p)).toEqual([0.4, 0.1]);
    slide(p, 'gas', 'End', 'ArrowUp');
    slide(p, 'brake', 'PageDown');
    expect(settled(p)).toEqual([1, 0]);
    slide(p, 'gas', 'Home', 'ArrowLeft');
    expect(settled(p)).toEqual([0, 0]);
    for (const c of ['KeyW', 'KeyP', 'Escape', 'Tab', 'Digit5']) expect(p.slid('gas', c), c).toBeNull();
  });

  it('let go of the sliders as soon as they are driven in another way', () => {
    for (const other of [(p: Pedals) => { p.keyDown('KeyS'); p.keyUp('KeyS'); }, (p: Pedals) => { p.press('brake', 1, 0.5); p.lift('brake', 1); }]) {
      const p = new Pedals();
      slide(p, 'gas', 'End');
      expect(settled(p)).toEqual([1, 0]);
      other(p);
      expect(settled(p)).toEqual([0, 0]);
    }
  });

  it('come up when the car stops, whatever held them', () => {
    const holds: ((p: Pedals) => void)[] = [(p) => slide(p, 'gas', 'End'), (p) => p.keyDown('ArrowUp'), (p) => p.press('gas', 1, 1)];
    for (const hold of holds) {
      const p = new Pedals();
      hold(p);
      expect(settled(p)).toEqual([1, 0]);
      p.release();
      expect([p.gas, p.brake]).toEqual([0, 0]);
      // And it does not start by itself on going on.
      expect(settled(p)).toEqual([0, 0]);
    }
  });

  it('start over with only what is held down by hand', () => {
    const p = new Pedals();
    slide(p, 'gas', 'End');
    settled(p);
    p.restart();
    // At once: not a moment of full throttle on the way up.
    expect([p.gas, p.brake]).toEqual([0, 0]);
    expect(settled(p)).toEqual([0, 0]);
    p.keyDown('ArrowUp');
    p.restart();
    expect(settled(p)).toEqual([1, 0]);
    p.keyUp('ArrowUp');
    p.press('gas', 7, 0.5);
    p.restart();
    expect(settled(p)).toEqual([0.5, 0]);
  });

  it('follow only the finger that is on them', () => {
    const p = new Pedals();
    p.press('gas', 1, 0.8);
    p.press('brake', 2, 0.3);
    expect(settled(p)).toEqual([0.8, 0.3]);
    p.lift('gas', 2);
    expect(settled(p)).toEqual([0.8, 0.3]);
    p.lift('gas', 1);
    expect(settled(p)).toEqual([0, 0.3]);
  });
});
