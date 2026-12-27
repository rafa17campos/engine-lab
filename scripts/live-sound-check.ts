/**
 * The sound of driving in real time, made offline: 0-100 km/h (or a time) at full pedal on a preset's
 * shipped map through liveDrive.ts and LiveSynth, fed 60 times a second as the page does. Checks the
 * signal (NaN, jumps, firing frequency, level) and times it, and writes a WAV to listen to:
 *
 *   npx tsx scripts/live-sound-check.ts <preset> [out.wav] [seconds]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { runPoint } from '../src/core/analysis';
import { cloneConfig } from '../src/core/config';
import { defaultVehicle } from '../src/core/drive';
import { EngineMap, mapKey } from '../src/core/engineMap';
import { PRESETS } from '../src/core/engines/presets';
import { advanceLive, liveModel, startLive } from '../src/core/liveDrive';
import { initWasmSync } from '../src/core/wasmSim';
import { LiveSynth, liveVoice } from '../src/ui/live/liveSynth';
import { mapHash } from '../src/ui/mapCache';
import { MASTER_GAIN, SoundPoint, soundPoint } from '../src/ui/sound';

initWasmSync(readFileSync('src/core/wasm/engine_core.wasm'));
const [id = 'vw_15etsi', file, most = '20'] = process.argv.slice(2);
const RATE = 48000, FRAME = 1 / 60;
const e = cloneConfig(PRESETS[id]);
const map = JSON.parse(readFileSync(`public/maps/${mapHash(mapKey(e))}.json`, 'utf8')) as EngineMap;
const t0 = performance.now();
const points = map.rpms.map((rpm) => { const c = cloneConfig(e); c.operating = { rpm, throttle: 1 }; return soundPoint(runPoint(c, { trace: true }).result)!; }) as SoundPoint[];
console.log(`${id}: ${points.length} full-pedal cycles in ${((performance.now() - t0) / 1000).toFixed(1)} s on one core`);

const m = liveModel(e, map, defaultVehicle(id));
let s = startLive(m);
const synth = new LiveSynth(liveVoice(points, e), RATE);
const control = (cut: number) => ({ rpm: s.rpm, amp: s.airShare, cut, temperature: s.exhaustT, boost: s.boost });
s = advanceLive(m, s, { pedal: 0, brake: 0 }, FRAME);
synth.set(control(0), 0);
synth.prime(0.3);
const out: number[] = [];
const block = new Float32Array(RATE * FRAME);
let spent = 0, bad = 0, jump = 0, last = 0, after = 0, checks = 0, off = 0;
const levels: string[] = [];
// A second at idle, full pedal to 100 km/h and a second and a half more, then the pedal up.
while (s.t < Number(most) && after < 3) {
  if (s.to100 !== undefined) after += FRAME;
  const cutBefore = s.cutTime, tBefore = s.t;
  s = advanceLive(m, s, { pedal: s.t < 1 ? 0 : after > 1.5 ? 0 : 1, brake: 0 }, FRAME);
  synth.set(control((s.cutTime - cutBefore) / (s.t - tBefore)), FRAME);
  const a = performance.now();
  synth.render(block);
  spent += performance.now() - a;
  for (const x of block) { if (!Number.isFinite(x)) bad++; jump = Math.max(jump, Math.abs(x - last)); last = x; }
  // As played: soft limiter and volume.
  for (const x of block) out.push((Math.tanh(Math.min(Math.max(x, -1), 1) * 2) / Math.tanh(2)) * MASTER_GAIN);
  // Every half second: does it repeat at the firing frequency?
  if (out.length % (RATE / 2) < block.length && out.length > 4096) {
    const v = out.slice(-4096);
    const firing = (s.rpm / 120) * e.cylinders.count, lag = RATE / firing;
    const like = (l: number) => { let ab = 0, aa = 0, bb = 0; for (let i = 0; i + l < v.length; i++) { ab += v[i] * v[i + l]; aa += v[i] ** 2; bb += v[i + l] ** 2; } return ab / Math.sqrt(aa * bb); };
    let best = Math.floor(lag * 0.75);
    for (let l = best; l <= lag * 1.25 && l < 3000; l++) if (like(l) > like(best)) best = l;
    if (lag < 1500) { checks++; if (Math.abs(best / lag - 1) > 0.08) off++; }
    levels.push(`${s.t.toFixed(1)} s ${s.rpm.toFixed(0)} rpm ${s.phase} gear ${s.gear + 1} level ${Math.sqrt(v.reduce((q, x) => q + x * x, 0) / v.length).toFixed(3)} firing ${firing.toFixed(0)} Hz heard ${(RATE / best).toFixed(0)} Hz`);
  }
}
const seconds = out.length / RATE;
console.log(levels.join('\n'));
console.log(`${id}: 0-100 in ${s.to100?.toFixed(1)} s, ${seconds.toFixed(1)} s of sound in ${spent.toFixed(0)} ms (${(spent / seconds).toFixed(1)} ms per second), NaN ${bad}, largest jump ${jump.toFixed(3)}, firing frequency off in ${off} of ${checks} checks`);
if (file) {
  // Loud enough to listen to: up to 0.9 of full scale.
  const top = out.reduce((a, x) => Math.max(a, Math.abs(x)), 0);
  const wav = Buffer.alloc(44 + out.length * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + out.length * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(out.length * 2, 40);
  out.forEach((x, i) => wav.writeInt16LE(Math.round((x / top) * 0.9 * 32767), 44 + i * 2));
  writeFileSync(file, wav);
}
