import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { asked, changed, cycleSample, driveSample, evidence, type Evidence, moves, movesHash, pace, shippedMap, TABLE_HEAD, tableCells } from '../scripts/live-moves';
import { cloneConfig } from '../src/core/config';
import type { DriveSpec } from '../src/core/drive';
import { PRESETS } from '../src/core/engines/presets';
import { LIVE } from '../src/core/liveDrive';
import { ROAD } from '../src/core/roadSim';
import { initWasmSync } from '../src/core/wasmSim';
import { MEASURED, MOVES } from '../src/ui/live/precision';
import { mapSums, sameSums } from '../src/ui/mapCache';

/** The panel says how far real time is from the full model: those figures must be of what it drives on. */
describe('the measured precision of real-time driving', () => {
  beforeAll(() => {
    initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
  });
  const now = (id: string, map = shippedMap(id)): Evidence => evidence(id, cloneConfig(PRESETS[id]), map);

  it('is there for every engine, and for no other', () => {
    expect(Object.keys(MEASURED).sort()).toEqual(Object.keys(PRESETS).sort());
    for (const p of Object.values(MEASURED)) expect(Object.keys(p!.manoeuvres)).toEqual([...MOVES]);
  });

  it('was measured on the maps, the models, the vehicles and the manoeuvres there are now', () => {
    const stale = Object.keys(PRESETS).flatMap((id) => { const why = MEASURED[id] ? changed(MEASURED[id], now(id)) : ['not measured']; return why.length ? [{ id, why }] : []; });
    expect(stale, `measure these again, and put their rows of the table it prints in the README:\n  npx tsx scripts/live-check.ts ${stale.map((x) => x.id).join(',')} src/ui/live/precision.json\n`).toEqual([]);
  });

  it('is what the README says', () => {
    const lines = new TextDecoder().decode(readFileSync('README.md')).split('\n');
    const cells = (line: string) => line.split('|').slice(1, -1).map((x) => x.trim());
    const head = lines.findIndex((line) => line.startsWith('|') && cells(line).join() === TABLE_HEAD.join());
    expect(head, `a table with the columns ${TABLE_HEAD.join(', ')}`).toBeGreaterThan(0);
    const rows = lines.slice(head + 2, lines.findIndex((line, i) => i > head && !line.startsWith('|'))).map((line) => cells(line).slice(1));
    // In the order of the presets; the names there are for people.
    expect(rows).toEqual(Object.keys(PRESETS).map((id) => tableCells(MEASURED[id]!)));
  });

  const id = 'vw_15etsi';
  /** Run something with a number changed for the time it takes. */
  const having = <T extends object, K extends keyof T>(where: T, key: K, value: T[K], then: () => void) => {
    const was = where[key];
    where[key] = value;
    try { then(); } finally { where[key] = was; }
  };

  it('is out of date if the map, the engine side of the live model, a manoeuvre or the full model changes', () => {
    const was = now(id);
    expect(changed(was, now(id))).toEqual([]);
    const map = shippedMap(id);
    for (const row of map.points) row[row.length - 1].torque *= 1.0005;
    expect(changed(was, now(id, map))).toEqual(['another map', 'the live model drives differently']);
    having(LIVE, 'workDelay', { spark: 380, diesel: 90 }, () => expect(changed(was, now(id))).toEqual(['the live model drives differently']));
    expect(changed(was, { ...was, moves: '' })).toEqual(['other manoeuvres or vehicle']);
    expect(changed(was, { ...was, full: was.full.map((x, i) => (i === 1 ? x * 1.0005 : x)) })).toEqual(['the full model drives differently']);
    // What the full model drives there: the change of gear; and what the turbo ones run on their own.
    expect(driveSample()[4]).toBe(2);
    for (const [k, p] of Object.entries(PRESETS)) expect(cycleSample(k).length, k).toBe(p.turbo?.enabled ? 3 : 0);
    expect(moves(pace(id)).gears.changes).toBe(true);
  });

  it('what the full model is asked for: another car, pedal or gear change is another, other tyres are not', () => {
    const map = shippedMap(id);
    const other = (change: (specs: DriveSpec[]) => void) => { const specs = structuredClone(asked(id, PRESETS[id], map)); change(specs); return movesHash(specs); };
    const was = other(() => {});
    expect(was).toBe(now(id).moves);
    const gears = MOVES.indexOf('gears'), tip = MOVES.indexOf('tip');
    const others = [
      other((s) => { for (const x of s) x.vehicle.mass += 1; }),
      other((s) => { s[tip].pedal[2].pedal += 0.01; }),
      other((s) => { s[tip].pedal[2].t += 0.01; }),
      other((s) => { s[gears].shift!.time! += 0.01; }),
      other((s) => { s[tip].startRpm += 10; }),
      other((s) => { s[tip].duration += 0.1; }),
    ];
    expect(new Set([was, ...others]).size).toBe(1 + others.length);
    expect(other((s) => { for (const { vehicle: v } of s) { v.traction = 2; v.grip = 2; v.downforceArea = 3; } })).toBe(was);
    // The map has its own place in the evidence.
    expect(other((s) => { s[gears].shift!.fullLoad![3].torque += 1; })).toBe(was);
  });

  it('stays good if what those manoeuvres do not use changes: the launch, the box at part pedal, the wheels', () => {
    const was = now(id);
    const same = () => expect(changed(was, now(id))).toEqual([]);
    having(LIVE, 'bite', LIVE.bite + 50, same);
    having(LIVE, 'autoPedal', [0.3, 0.8], same);
    having(LIVE, 'autoShare', 0.3, same);
    having(LIVE, 'autoDwell', 1, same);
    having(ROAD, 'rotatingMass', 0.1, same);
  });

  it('a map learned again is the same map, however long it took and whatever its last digits', () => {
    for (const id of Object.keys(PRESETS)) {
      const map = shippedMap(id);
      const again = shippedMap(id);
      again.computeSeconds = 3 * map.computeSeconds + 1;
      again.points.forEach((row, i) => row.forEach((p, k) => { const x = 1 + ((i + k) % 2 ? 1e-6 : -1e-6); p.torque *= x; p.fuel *= x; p.air *= x; p.exhaustT *= x; p.boost *= x; }));
      expect(sameSums(mapSums(map), mapSums(again)), id).toBe(true);
      for (const key of ['torque', 'fuel', 'exhaustT'] as const) {
        const other = shippedMap(id);
        other.points[5][9][key] *= 1.01;
        expect(sameSums(mapSums(map), mapSums(other)), `${id} ${key}`).toBe(false);
      }
    }
  });
});
