/** Drive a learned map (scripts/learn-map.ts) along the routes: npx tsx scripts/road-check.ts <preset> <map.json> */
import { readFileSync } from 'node:fs';
import { PRESETS } from '../src/core/engines/presets';
import { cloneConfig } from '../src/core/config';
import { defaultVehicle } from '../src/core/drive';
import { EngineMap, lookup } from '../src/core/engineMap';
import { buildRoute, DEFAULT_ROUTE } from '../src/core/routes';
import { simulateRoad } from '../src/core/roadSim';

const [id, file] = process.argv.slice(2);
const e = cloneConfig(PRESETS[id]);
const map: EngineMap = JSON.parse(readFileSync(file, 'utf8'));
const v = defaultVehicle(id);
if (process.env.MASS) v.mass = Number(process.env.MASS);
console.log('torque at full pedal:', map.rpms.map((n, i) => `${n}:${map.points[i][map.pedals.length - 1].torque.toFixed(0)}`).join(' '));
console.log('motoring:', map.motoring.map((t) => t.toFixed(0)).join(' '));
const bsfc = (n: number, p: number) => { const q = lookup(map, n, p); return (q.fuel * 3.6e9) / (q.torque * n * Math.PI / 30); };
console.log('BSFC g/kWh at 2000 rpm, pedal 0.3/0.5/1:', [0.3, 0.5, 1].map((p) => bsfc(2000, p).toFixed(0)).join(' '));
for (const id2 of ['wltp', 'nedc', 'climb', 'cruise'] as const) {
  const t0 = performance.now();
  const r = simulateRoad(e, map, v, buildRoute({ ...DEFAULT_ROUTE, id: id2 }));
  const gears = new Map<number, number>();
  for (const s of r.samples) gears.set(s.gear, (gears.get(s.gear) ?? 0) + 1);
  console.log(`${id2.padEnd(6)} ${(r.distance / 1000).toFixed(2)} km ${r.time.toFixed(0)} s: ${r.litresPer100km.toFixed(2)} l/100km, CO2 ${r.co2PerKm.toFixed(0)} g/km, NOx ${r.pollutants.nox.toFixed(0)} mg/km, CO ${r.pollutants.co.toFixed(0)}, HC ${r.pollutants.hc.toFixed(0)}, PM ${r.pollutants.pm.toFixed(1)}; short ${r.timeShort.toFixed(0)} s (max ${(r.maxShort * 3.6).toFixed(1)} km/h); phases ${r.phases.map((p) => `${p.name} ${p.litresPer100km.toFixed(1)}`).join(', ')}; gears ${[...gears].sort((a, b) => a[0] - b[0]).map(([g, n]) => `${g}:${n}`).join(' ')}; ${(performance.now() - t0).toFixed(0)} ms`);
}
