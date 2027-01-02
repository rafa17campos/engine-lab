import { describe, expect, it } from 'vitest';
import { type FieldEvent, fieldStep, typedNumber } from '../src/ui/typing';

/** A number field (src/ui/numField.tsx) without a page: its value lives outside it, as in the panels. */
function field(value: number, min = 0, max = 10000) {
  const f = {
    value, text: null as string | null, sent: [] as number[],
    get shown() { return f.text ?? String(f.value); },
    on(event: FieldEvent) {
      const { text, send } = fieldStep(event, f.value, min, max);
      f.text = text;
      if (send !== undefined) { f.sent.push(send); f.give(send); }
    },
    type(text: string) { for (let i = 1; i <= text.length; i++) f.on({ kind: 'typed', text: text.slice(0, i) }); },
    /** The browser's own change, Enter, leaving the field and finishTyping all end here. */
    finish() { f.on({ kind: 'finished', shown: f.shown }); },
    give(v: number) { if (v !== f.value) { f.value = v; f.on({ kind: 'given' }); } },
  };
  return f;
}

describe('a number being typed', () => {
  it('counts when it is finished, and not before', () => {
    const f = field(1200);
    f.type('1500');
    expect([f.shown, f.value, f.sent]).toEqual(['1500', 1200, []]);
    f.finish();
    expect([f.shown, f.value, f.sent]).toEqual(['1500', 1500, [1500]]);
  });

  it('counts once, however many ways it is finished: Enter, the browser\'s change and then leaving the field', () => {
    const f = field(1200);
    f.type('1500');
    f.finish(); f.finish(); f.finish();
    expect([f.value, f.sent]).toEqual([1500, [1500]]);
  });

  it('is the same number if the second way comes before the value is back from outside', () => {
    // Neither the old value nor half of the new one.
    const events = [1, 2].map(() => fieldStep({ kind: 'finished', shown: '1500' }, 1200, 0, 10000));
    expect(events).toEqual([{ text: null, send: 1500 }, { text: null, send: 1500 }]);
  });

  it('goes to the nearest in range, and shows it', () => {
    const f = field(1200, 100, 3000);
    f.type('99999'); f.finish();
    expect([f.shown, f.value]).toEqual(['3000', 3000]);
    f.type('5'); f.finish();
    expect([f.shown, f.value]).toEqual(['100', 100]);
    // Already at the end of the range: nothing new to hand on, but what was typed goes.
    f.type('7'); f.finish();
    expect([f.shown, f.sent]).toEqual(['100', [3000, 100]]);
  });

  it('left empty or no number, the value there was comes back', () => {
    // A number field gives an empty text for what is no number.
    for (const text of ['', ' ', '-', 'e']) {
      const f = field(1200);
      f.on({ kind: 'typed', text }); f.finish();
      expect([f.shown, f.sent], JSON.stringify(text)).toEqual(['1200', []]);
    }
    const f = field(1200);
    f.on({ kind: 'typed', text: '0' }); f.finish();
    expect(f.sent).toEqual([0]);
  });

  it('another value from outside takes the place of what was half typed', () => {
    const f = field(1200);
    f.type('15');
    f.give(900);
    expect(f.shown).toBe('900');
    f.finish();
    expect([f.value, f.sent]).toEqual([900, []]);
  });

  it('leaving a field nobody typed in does nothing', () => {
    const f = field(1200.5);
    f.finish();
    expect([f.shown, f.sent]).toEqual(['1200.5', []]);
  });
});

it('a typed number: a comma or a typographic minus will do; nothing, or no number, is not 0', () => {
  expect(['1.5', ' 2,5 ', '−3', '-3', '0'].map(typedNumber)).toEqual([1.5, 2.5, -3, -3, 0]);
  expect(['', '  ', 'abc', '1e999', '-'].map(typedNumber)).toEqual([undefined, undefined, undefined, undefined, undefined]);
});
