/**
 * Runner lengths a maker would have picked: for each pair of intake and exhaust length, the power
 * at the rated speed and where the power peaks. The Formula 1 presets take theirs from here (they are not
 * published): the pair with the most power at the rated speed among those that peak there.
 *   npx tsx scripts/tune-runners.ts <preset> <intake mm,…> <exhaust mm,…> <rpm,…> <rated rpm>
 * The three presets were picked with
 *   cosworth_ca2006 110,120,130,140,150 270,300,330,360,400 17750,18500,19250,19750,20000 19250
 *   cosworth_tj2005 90,100,110,120,130 270,300,330,360,400 17250,18000,18750,19250,19500 18750
 *   honda_ra121e 130,140,150,160,170,180 350,400,450,500,550 12000,12750,13500,14000,14500 13500
 * (the RA121E's is the middle of a flat top, 400 to 500 mm). A wider scan came first, so that these are not its edges.
 */
import { readFileSync } from 'node:fs';
import { simulate } from '../src/core/backend';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { initWasmSync } from '../src/core/wasmSim';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
const [id, intakes, exhausts, speeds, rated] = process.argv.slice(2);
const list = (s: string) => s.split(',').map(Number);
const rows: { intake: number; exhaust: number; power: number; peak: number }[] = [];
for (const intake of list(intakes)) {
  for (const exhaust of list(exhausts)) {
    const e = cloneConfig(PRESETS[id]);
    e.ambient = { ...e.ambient, pressure: 99000, temperature: 298 };
    e.intake.runnerLength = intake / 1000;
    e.exhaust.runnerLength = exhaust / 1000;
    const power = list(speeds).map((rpm) => {
      e.operating = { rpm, throttle: 1 };
      return simulate(e, { trace: false }).power / 1000;
    });
    rows.push({ intake, exhaust, power: power[list(speeds).indexOf(Number(rated))], peak: list(speeds)[power.indexOf(Math.max(...power))] });
  }
}
rows.sort((a, b) => b.power - a.power);
for (const r of rows) console.log(`intake ${r.intake} mm, exhaust ${r.exhaust} mm: ${r.power.toFixed(1)} kW at ${rated} rpm, peak at ${r.peak}${r.peak === Number(rated) ? '  <' : ''}`);
