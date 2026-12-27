import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { liveProbe, sameProbe } from '../scripts/live-probe';
import { cloneConfig } from '../src/core/config';
import { EngineMap, mapKey } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import { LIVE } from '../src/core/liveDrive';
import { mapHash } from '../src/ui/mapCache';
import measured from '../src/ui/live/precision.json';

const AGAIN = 'measure it again: npx tsx scripts/live-check.ts all src/ui/live/precision.json, and put its table in the README';

/** The panel says how far real time is from the full model: those figures must be of what it drives on. */
describe('the measured precision of real-time driving', () => {
  const presets = measured.presets as Record<string, { map: string; probe: number[]; manoeuvres: object } | undefined>;

  it('is there for every engine, and for no other', () => {
    expect(Object.keys(presets).sort()).toEqual(Object.keys(PRESETS).sort());
    for (const p of Object.values(presets)) expect(Object.keys(p!.manoeuvres).sort()).toEqual(['floor', 'gears', 'neutral', 'part', 'tip']);
  });

  it('was measured on the maps shipped now, with the live model and the vehicles there are now', () => {
    for (const id of Object.keys(PRESETS)) {
      const e = cloneConfig(PRESETS[id]);
      const map = JSON.parse(new TextDecoder().decode(readFileSync(`public/maps/${mapHash(mapKey(e))}.json`))) as EngineMap;
      expect(map.key, id).toBe(mapKey(e));
      expect(presets[id]?.map, `${id} has another map: ${AGAIN}`).toBe(mapHash(JSON.stringify(map)));
      const probe = liveProbe(id, e, map);
      expect(sameProbe(probe, presets[id]!.probe), `${id} drives differently, ${probe} instead of ${presets[id]!.probe}: ${AGAIN}`).toBe(true);
    }
  });

  it('the probe notices a small change of the map or the model', () => {
    const e = cloneConfig(PRESETS.vw_15etsi);
    const map = JSON.parse(new TextDecoder().decode(readFileSync(`public/maps/${mapHash(mapKey(e))}.json`))) as EngineMap;
    const was = liveProbe('vw_15etsi', e, map);
    expect(sameProbe(was, liveProbe('vw_15etsi', e, map))).toBe(true);
    const bite = LIVE.bite;
    LIVE.bite += 1;
    try { expect(sameProbe(was, liveProbe('vw_15etsi', e, map))).toBe(false); } finally { LIVE.bite = bite; }
    for (const row of map.points) row[row.length - 1].torque *= 1.0005;
    expect(sameProbe(was, liveProbe('vw_15etsi', e, map))).toBe(false);
  });
});
