import { describe, expect, it } from 'vitest';
import type { Learned } from '../src/ui/roadTab';
import { type Here, type Said, tell, toTell } from '../src/ui/simple/told';

/** The app as far as this goes: how the last learning ended, and what each screen says of it in turn. */
function app() {
  let learned: Learned | null = null, said: Said = null;
  return {
    ends: (key: string, ok: boolean) => { learned = { key, ok }; },
    /** On that screen with that engine: what it says. */
    at(place: string | null, key: string, map: { key: string } | null = null) {
      const here: Here = { place, key }, now = toTell(learned, here, map), x = tell(said, now, here);
      said = x.said;
      if (x.over && x.over === learned) learned = null;
      return now && (now.ok ? 'learned' : 'failed');
    },
  };
}

describe('telling how learning to drive an engine ended', () => {
  it('says it on the screen of that engine, until the visitor leaves it', () => {
    for (const ok of [true, false]) {
      const a = app(), what = ok ? 'learned' : 'failed';
      expect(a.at('engine', 'this')).toBeNull();
      a.ends('this', ok);
      expect(a.at('engine', 'another')).toBeNull();
      expect(a.at('engine', 'this')).toBe(what);
      // The same screen drawn again: it is still there to be read.
      expect(a.at('engine', 'this')).toBe(what);
      a.at('engine', 'another');
      expect(a.at('engine', 'this')).toBeNull();
    }
  });

  it('is told once it has been on any screen of that engine', () => {
    for (const [first, then] of [['engine', 'driving'], ['driving', 'engine'], ['complete', 'engine']]) {
      const a = app();
      a.ends('this', true);
      expect(a.at(first, 'this'), first).toBe('learned');
      a.at(then, 'this');
      expect(a.at(then, 'this'), then).toBeNull();
    }
  });

  it('waits while the screen says nothing of it', () => {
    const a = app();
    a.ends('this', true);
    for (let i = 0; i < 2; i++) expect(a.at(null, 'this')).toBeNull();
    expect(a.at('engine', 'this')).toBe('learned');
  });

  it('starts again with another learning', () => {
    const a = app();
    a.ends('this', false);
    a.at('engine', 'this');
    a.ends('this', true);
    expect(a.at('engine', 'this')).toBe('learned');
    a.ends('another', true);
    expect(a.at('engine', 'this')).toBeNull();
    expect(a.at('engine', 'another')).toBe('learned');
  });

  it('never says that an engine with its map could not be learned', () => {
    const a = app();
    a.ends('this', false);
    expect(a.at('engine', 'this', { key: 'this' })).toBeNull();
    expect(a.at('engine', 'this', { key: 'another' })).toBe('failed');
    a.ends('this', true);
    expect(a.at('engine', 'this', { key: 'this' })).toBe('learned');
  });
});
