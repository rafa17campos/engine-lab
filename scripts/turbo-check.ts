/**
 * Where the turbo presets' compressors work at full pedal, as shipped (the ECU's own maps):
 *   npx tsx scripts/turbo-check.ts [preset,…]
 * One line per speed: torque, power, boost, tip speed, compressor efficiency, flow over the
 * end of the measured speed lines (choke), margin to the surge line, exhaust back pressure and
 * the diagnosis. Exits with an error if a stock engine leaves its compressor's map (choke,
 * surge) or over-speeds it: run it after touching the compressor model or a turbo preset, and
 * before relearning maps. The wastegate petrol presets are known to run past the end of
 * their compressor's map from 5000 rpm (see the README's limitations): that is reported, not
 * counted.
 * RPMS=1500,2000 picks the speeds (default: the ECU's boost axis from 1500 rpm up);
 * BOOST=0.9 tries that full-pedal boost (bar gauge) at every speed instead of the map's;
 * COMPRESSOR=highFlow and TRIM=61 try another kind of compressor or trim.
 */
import { cloneConfig, CompressorFamily } from '../src/core/config';
import { diagnoseResult, surgeMargin } from '../src/core/diagnostics';
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';

const OFF_MAP = new Set(['compressorChoke', 'compressorSurge', 'turboOverspeed']);
/** Presets whose engine asks its real compressor wheel for more air than its map holds at high rpm. */
const KNOWN_CHOKE = new Set(['vw_14tsi', 'vw_15etsi']);
const asShipped = !process.env.BOOST && !process.env.COMPRESSOR && !process.env.TRIM;
const ids = process.argv[2] ? process.argv[2].split(',') : Object.keys(PRESETS).filter((id) => PRESETS[id].turbo?.enabled);
let bad = 0;
for (const id of ids) {
  const preset = PRESETS[id];
  if (!preset?.turbo?.enabled || !preset.ecu?.boost) { console.error(`${id}: not a turbo preset with an ECU`); process.exit(2); }
  const rpms = process.env.RPMS ? process.env.RPMS.split(',').map(Number) : preset.ecu.boost.x.filter((r) => r >= 1500 && r <= preset.ecu!.revLimit);
  for (const rpm of rpms) {
    const e = cloneConfig(preset);
    if (process.env.BOOST) e.ecu!.boost = { x: [rpm], z: [Number(process.env.BOOST) * 1e5] };
    if (process.env.COMPRESSOR) e.turbo!.compressor = process.env.COMPRESSOR as CompressorFamily;
    if (process.env.TRIM) e.turbo!.compressorTrim = Number(process.env.TRIM);
    e.operating = { rpm, throttle: 1 };
    const r = simulate(e, { trace: false });
    const tb = r.turbo!;
    const notes = diagnoseResult(e, r).map((d) => d.id);
    const off = notes.filter((n) => OFF_MAP.has(n) && !(n === 'compressorChoke' && KNOWN_CHOKE.has(id) && asShipped));
    bad += off.length;
    const surge = surgeMargin(e, tb);
    console.log([
      id.padEnd(14), String(rpm).padStart(5), `${r.torque.toFixed(0)} N·m`.padStart(8), `${(r.power / 1000).toFixed(0)} kW`.padStart(7),
      `boost ${(tb.boost / 1e5).toFixed(2)}`, `tip ${tb.tipSpeed.toFixed(0)}`, `eta ${tb.compressorEfficiency.toFixed(2)}`, `choke ${tb.chokeShare.toFixed(2)}`,
      `surge ${surge === undefined ? '  - ' : surge.toFixed(2)}`, `back ${(tb.exhaustBackpressure / 1e5).toFixed(2)}`, notes.join(','),
    ].join('  '));
  }
}
if (bad) { console.error(`${bad} point(s) off the compressor's map`); process.exit(1); }
