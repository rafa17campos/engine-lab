/** Synthesise a transient test's sound offline and check it (and time trace vs no trace). */
import { PRESETS } from '../src/core/engines/presets';
import { defaultVehicle, drive } from '../src/core/drive';
import { sequenceSound, soundPoint } from '../src/ui/sound';

const id = process.argv[2] ?? 'yamaha_sr500';
const v = defaultVehicle(id);
v.mode = 'neutral';
const spec = { vehicle: v, startRpm: 900, duration: 3, pedal: [{ t: 0, pedal: 0 }, { t: 0.5, pedal: 0 }, { t: 0.55, pedal: 1 }, { t: 1.2, pedal: 1 }, { t: 1.25, pedal: 0 }] };
const sounds: ReturnType<typeof soundPoint>[] = [];
const res = drive(PRESETS[id], spec, (_s, r) => sounds.push(soundPoint(r)), true);
const noTrace = drive(PRESETS[id], spec, undefined, false);
console.log(`trace ${res.computeSeconds.toFixed(1)} s, no trace ${noTrace.computeSeconds.toFixed(1)} s, cycles ${res.samples.length}`);
const peak = res.samples.reduce((m, s) => Math.max(m, s.rpm), 0);
console.log(`peak ${peak.toFixed(0)} rpm, end ${res.samples[res.samples.length - 1].rpm.toFixed(0)} rpm, cuts: ${[...new Set(res.samples.map((s) => s.cut ?? '-'))].join(',')}`);
for (const s of res.samples.filter((_, i) => i % 6 === 0)) console.log(`${s.t.toFixed(2)} ${s.rpm.toFixed(0)} T ${s.torque.toFixed(1)} thr ${s.throttle.toFixed(3)} ${s.cut ?? ''}`);
const last = res.samples[res.samples.length - 1];
const syn = sequenceSound(sounds as any, res.samples.map((s) => s.t), last.t + last.dt, PRESETS[id], 48000);
let nan = 0, sq = 0;
for (const x of syn.samples) { if (!Number.isFinite(x)) nan++; else sq += x * x; }
console.log(`samples ${syn.samples.length}, NaN ${nan}, rms ${Math.sqrt(sq / syn.samples.length).toFixed(2)}, level ${syn.level.toExponential(2)}`);
