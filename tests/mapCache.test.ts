import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloneConfig, type EngineConfig } from '../src/core/config';
import { type EngineMap, mapKey, mapRpms } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import { mapFor, mapInHand, mapStatus, saveMap } from '../src/ui/mapCache';

const map = (e: EngineConfig, rpms = mapRpms(e)) => ({ key: mapKey(e), rpms, points: [] }) as unknown as EngineMap;

/** A browser that keeps what is saved, with no maps shipped. */
function browser() {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
  vi.stubGlobal('fetch', async () => ({ ok: false }));
}

describe('learned maps kept', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives an engine its map, and none that ends short of its range', async () => {
    browser();
    const e = cloneConfig(PRESETS.mazda_skyactiv_20);
    e.ecu!.enabled = false;
    expect(await mapFor(e)).toBeNull();
    // Learned by a version that ended the maps at the limiter, with the ECU off too: same key, fewer rows.
    saveMap(map(e, mapRpms(PRESETS.mazda_skyactiv_20)));
    expect(await mapFor(e)).toBeNull();
    saveMap(map(e));
    expect((await mapFor(e))?.rpms).toEqual(mapRpms(e));
    expect(await mapFor(PRESETS.mazda_skyactiv_20)).toBeNull();
  });

  it('tells the learning of this engine from that of another', () => {
    const own = { key: 'this' }, other = { key: 'another' };
    // Being learned again, with a map in hand or not.
    for (const map of [null, own, other]) expect(mapStatus(map, 'this', true, 'this')).toBe('learning');
    // Another one's does not take its map away, nor the search for it.
    expect(mapStatus(own, 'this', true, 'another')).toBe('ready');
    expect(mapStatus(null, 'this', false, 'another')).toBe('checking');
    for (const map of [null, other]) expect(mapStatus(map, 'this', true, 'another')).toBe('learningOther');
    expect(mapStatus(null, 'this', true, null)).toBe('none');
    expect(mapStatus(other, 'this', true, null)).toBe('stale');
  });

  it('has in hand the map just learned, unless the engine on screen has its own', () => {
    const one = map(PRESETS.vw_15etsi), other = map(PRESETS.yamaha_sr500), again = map(PRESETS.vw_15etsi);
    expect(mapInHand(null, one, one.key)).toBe(one);
    // Learned again: the new one.
    expect(mapInHand(one, again, one.key)).toBe(again);
    // Another engine on screen by the time it ends: its map stays, if it is the one in hand.
    expect(mapInHand(other, one, other.key)).toBe(other);
    expect(mapInHand(other, one, one.key)).toBe(one);
    expect(mapInHand(other, one, 'a third')).toBe(one);
    expect(mapInHand(null, one, 'a third')).toBe(one);
  });
});
