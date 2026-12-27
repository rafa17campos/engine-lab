import { describe, expect, it, vi } from 'vitest';
import { backButton, type Entries } from '../src/ui/simple/backButton';

/** A tab's history: the page before the app's, the app's own entry and what it adds. Going back takes a moment. */
function tab() {
  vi.useFakeTimers();
  const states: unknown[] = ['the page before', null];
  const restored: ScrollRestoration[] = ['auto', 'auto'];
  let at = 1, screen = false, closed = 0;
  const go = (by: number) => { setTimeout(() => { if (states[at + by] === undefined) return; at += by; if (at > 0) button.moved(); }, 10); };
  const entries: Entries = {
    get state() { return states[at]; },
    get scrollRestoration() { return restored[at]; },
    set scrollRestoration(x) { restored[at] = x; },
    pushState: (s: unknown) => { states.splice(++at, Infinity, s); restored.splice(at, Infinity, restored[at - 1]); },
    back: () => go(-1),
  };
  const button = backButton(entries, () => { closed++; screen = false; button.set(false); });
  const show = (on: boolean) => { screen = on; button.set(on); };
  return {
    show, open: () => screen, closed: () => closed,
    back: () => { go(-1); vi.runAllTimers(); }, forward: () => { go(1); vi.runAllTimers(); }, wait: () => vi.runAllTimers(),
    /** Entries of the app up to where it is; 0 once it has been left. */
    entries: () => at, scrolls: () => restored[at],
    /** The page loaded again on the entry it was at. */
    reloaded: () => backButton(entries, () => {}),
  };
}

describe('the Back button while driving', () => {
  it('closes the screen and does not leave the page', () => {
    const t = tab();
    t.show(true);
    expect(t.entries()).toBe(2);
    t.back();
    expect([t.open(), t.closed(), t.entries()]).toEqual([false, 1, 1]);
    // The next one leaves, as it did before driving.
    t.back();
    expect(t.entries()).toBe(0);
  });

  it('leaves nothing behind when the page closes the screen by itself', () => {
    const t = tab();
    for (let i = 0; i < 3; i++) {
      t.show(true);
      expect([t.entries(), t.scrolls()]).toEqual([2, 'manual']);
      t.show(false);
      t.wait();
      expect([t.entries(), t.closed(), t.scrolls()]).toEqual([1, 0, 'auto']);
    }
    t.back();
    expect(t.entries()).toBe(0);
  });

  it('has one entry however many times it is told that it is open', () => {
    const t = tab();
    for (let i = 0; i < 3; i++) t.show(true);
    expect(t.entries()).toBe(2);
    for (let i = 0; i < 3; i++) t.show(false);
    t.wait();
    expect(t.entries()).toBe(1);
  });

  it('opened again before it has finished going back, it has its entry', () => {
    const t = tab();
    t.show(true);
    t.show(false);
    t.show(true);
    t.wait();
    expect([t.open(), t.closed(), t.entries()]).toEqual([true, 0, 2]);
    t.back();
    expect([t.open(), t.entries()]).toEqual([false, 1]);
  });

  it('does not stay on its entry with nothing open: forward, or loaded again there', () => {
    const t = tab();
    t.show(true);
    t.back();
    t.forward();
    expect([t.open(), t.entries()]).toEqual([false, 1]);
    const other = tab();
    other.show(true);
    other.reloaded().set(false);
    other.wait();
    expect(other.entries()).toBe(1);
  });
});
