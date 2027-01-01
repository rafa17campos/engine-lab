import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneConfig, type EngineConfig } from '../src/core/config';
import { type EngineMap, mapKey, mapRpms } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';

const map = (e: EngineConfig, rpms = mapRpms(e)) => ({ key: mapKey(e), rpms, points: [] }) as unknown as EngineMap;

/** A browser that keeps what is saved, unless it is `full`, with no maps shipped. */
function browser(full = false) {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { if (full) throw new Error('QuotaExceededError'); kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
  vi.stubGlobal('fetch', async () => ({ ok: false }));
}

describe('learned maps kept', () => {
  let cache: typeof import('../src/ui/mapCache');
  /** The page loaded again: nothing in memory. */
  const reload = async () => { vi.resetModules(); cache = await import('../src/ui/mapCache'); };
  beforeEach(reload);
  afterEach(() => vi.unstubAllGlobals());

  it('keeps what was learned until the page closes, if the browser cannot save it', async () => {
    const e = PRESETS.yamaha_sr500, one = map(e);
    for (const full of [true, false]) {
      browser(full);
      await reload();
      cache.saveMap(one);
      // With another engine on screen, the map goes out of hand: it is looked for on the way back.
      expect(cache.mapInHand(map(PRESETS.vw_15etsi), one, mapKey(PRESETS.vw_15etsi))).not.toBe(one);
      expect(await cache.mapFor(e), String(full)).toEqual(one);
      await reload();
      expect(await cache.mapFor(e), String(full)).toEqual(full ? null : one);
    }
  });

  it('asks again for the ones shipped with the site if their list did not come, and not once it has', async () => {
    browser();
    await reload();
    const e = PRESETS.yamaha_sr500, one = map(e), asked: string[] = [];
    let online = false;
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      if (!online) throw new TypeError('Failed to fetch');
      return Response.json(url.endsWith('index.json') ? [cache.mapHash(one.key)] : one);
    });
    expect(await cache.mapFor(e)).toBeNull();
    online = true;
    for (let i = 0; i < 2; i++) expect(await cache.mapFor(e)).toEqual(one);
    expect(asked.filter((url) => url === 'maps/index.json')).toHaveLength(2);
  });

  it('keeps the last eight in memory, the one learned again among them', async () => {
    browser(true);
    const engines = Array.from({ length: 9 }, (_, i) => { const e = cloneConfig(PRESETS.yamaha_sr500); e.cylinders.bore += i / 1000; return e; });
    for (const e of engines.slice(0, 8)) cache.saveMap(map(e));
    cache.saveMap(map(engines[0]));
    cache.saveMap(map(engines[8]));
    const there = await Promise.all(engines.map(async (e) => (await cache.mapFor(e)) !== null));
    expect(there).toEqual(engines.map((_, i) => i !== 1));
  });

  it('gives an engine its map, and none that ends short of its range', async () => {
    browser();
    // One whose range goes on past its limiter; that of the Mazda ends there, with the ECU or without.
    const e = cloneConfig(PRESETS.psa_dw10cted4), short = mapRpms(e);
    e.ecu!.enabled = false;
    expect(mapRpms(e)).not.toEqual(short);
    expect(await cache.mapFor(e)).toBeNull();
    // Learned by a version that ended the maps at the limiter, with the ECU off too: same key, fewer rows.
    cache.saveMap(map(e, short));
    await reload();
    expect(await cache.mapFor(e)).toBeNull();
    cache.saveMap(map(e));
    expect((await cache.mapFor(e))?.rpms).toEqual(mapRpms(e));
    expect(await cache.mapFor(PRESETS.psa_dw10cted4)).toBeNull();
  });

  it('tells the learning of this engine from that of another', () => {
    const own = { key: 'this' }, other = { key: 'another' };
    // Being learned again, with a map in hand or not.
    for (const map of [null, own, other]) expect(cache.mapStatus(map, 'this', true, 'this')).toBe('learning');
    // Another one's does not take its map away, nor the search for it.
    expect(cache.mapStatus(own, 'this', true, 'another')).toBe('ready');
    expect(cache.mapStatus(null, 'this', false, 'another')).toBe('checking');
    for (const map of [null, other]) expect(cache.mapStatus(map, 'this', true, 'another')).toBe('learningOther');
    expect(cache.mapStatus(null, 'this', true, null)).toBe('none');
    expect(cache.mapStatus(other, 'this', true, null)).toBe('stale');
  });

  it('has in hand the map just learned, unless the engine on screen has its own', () => {
    const one = map(PRESETS.vw_15etsi), other = map(PRESETS.yamaha_sr500), again = map(PRESETS.vw_15etsi);
    expect(cache.mapInHand(null, one, one.key)).toBe(one);
    // Learned again: the new one.
    expect(cache.mapInHand(one, again, one.key)).toBe(again);
    // Another engine on screen by the time it ends: its map stays, if it is the one in hand.
    expect(cache.mapInHand(other, one, other.key)).toBe(other);
    expect(cache.mapInHand(other, one, one.key)).toBe(one);
    expect(cache.mapInHand(other, one, 'a third')).toBe(one);
    expect(cache.mapInHand(null, one, 'a third')).toBe(one);
  });
});
