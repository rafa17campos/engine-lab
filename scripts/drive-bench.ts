/** Run a transient test from the command line: npx tsx scripts/drive-bench.ts <preset> [gear] [seconds] [neutral] */
import { PRESETS } from '../src/core/engines/presets';
import { defaultVehicle, drive } from '../src/core/drive';

const [id = 'vw_15etsi', gear = '1', secs = '4', mode = 'car'] = process.argv.slice(2);
const v = defaultVehicle(id);
v.gear = Number(gear);
v.mode = mode === 'neutral' ? 'neutral' : 'car';
const seconds = Number(secs);
const res = drive(PRESETS[id], {
  vehicle: v,
  startRpm: mode === 'neutral' ? 900 : 1500,
  duration: seconds,
  pedal: mode === 'neutral' ? [{ t: 0, pedal: 0 }, { t: 0.5, pedal: 0 }, { t: 0.55, pedal: 1 }, { t: 1.5, pedal: 1 }, { t: 1.55, pedal: 0 }] : [{ t: 0, pedal: 0.2 }, { t: 0.3, pedal: 0.2 }, { t: 0.35, pedal: 1 }],
}, undefined, true);
let last = -1;
for (const s of res.samples) {
  if (s.t - last < 0.25) continue;
  last = s.t;
  console.log(`${s.t.toFixed(2)} s ${s.rpm.toFixed(0).padStart(5)} rpm ${(s.speed * 3.6).toFixed(0).padStart(3)} km/h  T ${s.torque.toFixed(0).padStart(4)}  boost ${(s.boost / 1e5).toFixed(2)}/${(s.target / 1e5).toFixed(2)}  spark ${s.spark?.toFixed(1)} ret ${s.knockRetard.toFixed(1)} ${s.cut ?? ''} thr ${s.throttle.toFixed(2)}`);
}
const simTime = res.samples.reduce((a, s) => a + s.dt, 0);
const run = res.computeSeconds - res.setupSeconds;
console.log(`${id}: ${res.samples.length} cycles, ${simTime.toFixed(2)} s simulated, setup ${res.setupSeconds.toFixed(1)} s + transient ${run.toFixed(1)} s → ${(run / simTime).toFixed(1)}× real time, ${((run * 1000) / res.samples.length).toFixed(0)} ms/cycle${res.stalled ? ' STALLED' : ''}`);
