import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { defaultVehicle, type Vehicle } from '../src/core/drive';
import { type EngineMap, immediatePedal, mapKey, torqueAt } from '../src/core/engineMap';
import type { EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { performanceSheet } from '../src/core/performance';
import { mapHash } from '../src/ui/mapCache';

// On the maps shipped with the site: nothing here runs the engine.
const shipped = (key: string): EngineMap => JSON.parse(new TextDecoder().decode(readFileSync(new URL(`../public/maps/${mapHash(key)}.json`, import.meta.url))));

/** Air and rolling drag at a road speed, N. */
const drag = (e: EngineConfig, v: Vehicle, u: number) => v.mass * 9.81 * v.rollingResistance + 0.5 * (e.ambient.pressure / (287 * e.ambient.temperature)) * v.dragArea * u * u;
/** Engine speed at a road speed in a gear (from 0), rpm. */
const turns = (v: Vehicle, u: number, gear: number) => (u * v.gears[gear] * 30) / v.wheelRadius / Math.PI;
/**
 * Acceleration in a gear, m/s², written out again for `performanceSheet` to be measured against. `pedal`:
 * the one there is torque for at an engine speed; `slippingAt`: the engine held at another speed by the clutch.
 */
function pull(e: EngineConfig, map: EngineMap, v: Vehicle, u: number, gear: number, pedal = (_n: number) => 1, slippingAt?: number) {
  const ratio = v.gears[gear] / v.wheelRadius, eta = v.drivelineEfficiency, n = slippingAt ?? turns(v, u, gear);
  const engine = slippingAt ? 0 : v.engineInertia * ratio ** 2 * eta;
  return (torqueAt(map, n, pedal(n)) * ratio * eta - drag(e, v, u)) / (v.mass * 1.04 + engine);
}
/** All the grip in the world: only the engine holds the car back. */
const GRIP = 99;

it('80-120 km/h in a gear: the engine pulls with the torque of its own speed, not with that of pulling away', () => {
  let exact = 0;
  for (const [id, e] of Object.entries(PRESETS)) {
    const map = shipped(mapKey(e)), v: Vehicle = { ...defaultVehicle(id), traction: GRIP };
    const sheet = performanceSheet(e, map, v);
    let compared = 0;
    for (const { gear, time } of sheet.elasticity) {
      if (time === undefined) continue;
      const seconds = (pedal?: (n: number) => number) => {
        const dt = 0.001;
        let t = 0;
        for (let u = 80 / 3.6; u < 120 / 3.6 && t < 60; t += dt) u += pull(e, map, v, u, gear - 1, pedal) * dt;
        return t;
      };
      // With the boost there at once, no engine does it sooner; and without ever getting more than there is
      // at once, none does it later. With no turbo to wait for, they are the same.
      const soonest = seconds(), latest = seconds((n) => immediatePedal(map, n).pedal);
      const said = `${id}, gear ${gear}: ${time.toFixed(2)} s, between ${soonest.toFixed(2)} and ${latest.toFixed(2)}`;
      expect(time, said).toBeGreaterThan(0.99 * soonest);
      expect(time, said).toBeLessThan(1.01 * latest);
      if (latest < 1.001 * soonest) exact++;
      compared++;
    }
    expect(compared, id).toBeGreaterThan(0);
  }
  expect(exact).toBeGreaterThan(0);
});

it('the clutch slips once, to pull away: a change up that leaves the engine below that speed finds it locked', () => {
  const e = PRESETS.mazda_skyactiv_20, map = shipped(mapKey(e)), own = defaultVehicle('mazda_skyactiv_20');
  // Two gears far apart.
  const v: Vehicle = { ...own, gears: [own.gears[0], own.gears[0] / 5], traction: GRIP };
  const { zeroTo100, launchRpm, shiftRpm, shiftTime } = performanceSheet(e, map, v);
  expect(shiftRpm[0] / 5).toBeLessThan(0.9 * launchRpm);
  const dt = 0.001;
  let t = 0, u = 0;
  for (; turns(v, u, 0) < launchRpm; t += dt) u += pull(e, map, v, u, 0, undefined, launchRpm) * dt;
  for (; turns(v, u, 0) < shiftRpm[0]; t += dt) u += pull(e, map, v, u, 0) * dt;
  for (const end = t + shiftTime; t < end; t += dt) u -= (drag(e, v, u) / (v.mass * 1.04)) * dt;
  for (; u < 100 / 3.6; t += dt) u += pull(e, map, v, u, 1) * dt;
  expect(Math.abs(zeroTo100! / t - 1), `${zeroTo100!.toFixed(2)} s, and ${t.toFixed(2)} written out again`).toBeLessThan(0.01);
});
