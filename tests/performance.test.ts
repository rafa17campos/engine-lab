import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { defaultVehicle } from '../src/core/drive';
import { type EngineMap, mapKey, torqueAt } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import { performanceSheet } from '../src/core/performance';
import { mapHash } from '../src/ui/mapCache';

// On the maps shipped with the site: nothing here runs the engine.
const shipped = (key: string): EngineMap => JSON.parse(new TextDecoder().decode(readFileSync(new URL(`../public/maps/${mapHash(key)}.json`, import.meta.url))));

it('80-120 km/h in a gear: the engine pulls with the torque of its own speed, not with that of pulling away', () => {
  for (const [id, e] of Object.entries(PRESETS)) {
    const map = shipped(mapKey(e)), v = defaultVehicle(id);
    const sheet = performanceSheet(e, map, v);
    let compared = 0;
    for (const { gear, time } of sheet.elasticity) {
      if (time === undefined) continue;
      // The same pull with the turbo already spun up and the boost there at once: no engine does it sooner.
      const G = v.gears[gear - 1], r = v.wheelRadius, eta = v.drivelineEfficiency;
      const rho = e.ambient.pressure / (287 * e.ambient.temperature), dt = 0.001;
      const mass = v.mass * 1.04 + v.engineInertia * (G / r) ** 2 * eta;
      let best = 0;
      for (let u = 80 / 3.6; u < 120 / 3.6; best += dt) {
        const pull = (torqueAt(map, (u * G * 30) / r / Math.PI, 1) * G * eta) / r;
        u += ((pull - v.mass * 9.81 * v.rollingResistance - 0.5 * rho * v.dragArea * u * u) / mass) * dt;
      }
      expect(time, `${id}, gear ${gear}: ${time.toFixed(2)} s against ${best.toFixed(2)}`).toBeGreaterThan(0.99 * best);
      compared++;
    }
    expect(compared, id).toBeGreaterThan(0);
  }
});
