/**
 * Full-load comparison of the presets with the makers' published figures.
 * Usage: npx tsx scripts/compare-real-engines.ts [preset-id]
 *
 * Ratings (ECE R85 / SAE J1349) are measured with 99 kPa dry air at 25 °C, so the runs use
 * that. At each speed the spark is set like an ECU would: best torque without knock. Road
 * engines enrich to λ 0.9 at high speed (as their ECUs do); racing engines keep their preset λ.
 *
 * Sources: Yamaha SR500 and Honda CBR600RR press/spec data; Mazda MX-5 owner's manual
 * (SkyActiv-G 2.0); Toyota 1KR-FE specification tables; VW EA211 1.4 TSI (CZDA) data;
 * Cosworth CA2006 and TJ2005 (Grand Prix Engines notes, F1Technical); Honda RA121E
 * (Honda's own engine page: 735 PS @ 13,500); VW EA211 evo 1.5 TSI 150 (auto-data.net, autohints);
 * PSA DW10CTED4 2.0 HDi 150 (PSA HDi engine data, autohints, mymotorlist); VW EA211 evo2 1.5 TSI
 * 150 (Volkswagen press release, 2021).
 * The swept angle replaces the ECU's spark (or injection) map, which would otherwise override
 * it, and knock control is off; the rest of the ECU (mixture, boost, cams) works as in the car.
 * Diesels have no spark: the injection start is swept instead, best torque with peak
 * pressure below 190 bar (what the block is built for; the ECU's limiter holds it right at 190).
 */
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';

type Ref = { torque: [number, number]; power: [number, number]; rpms: number[]; enrich?: number };
const REFS: Record<string, Ref> = {
  yamaha_sr500: { torque: [36, 5500], power: [24, 6500], rpms: [2500, 3500, 4500, 5500, 6500, 7000], enrich: 5000 },
  mazda_skyactiv_20: { torque: [205, 4000], power: [135, 7000], rpms: [1500, 2500, 3500, 4000, 5000, 6000, 7000, 7500], enrich: 4500 },
  toyota_1kr: { torque: [94, 3600], power: [52, 6000], rpms: [1500, 2500, 3600, 4500, 5000, 6000, 6500], enrich: 4500 },
  // Euro 6d: this engine keeps λ 1 everywhere, no full-load enrichment.
  vw_15etsi: { torque: [250, 2500], power: [110, 5500], rpms: [1500, 2500, 3500, 4500, 5500, 6000] },
  vw_15tsi_evo2: { torque: [250, 2500], power: [110, 5500], rpms: [1500, 2500, 3500, 4500, 5500, 6000] },
  psa_dw10cted4: { torque: [340, 2000], power: [110, 3750], rpms: [1250, 1500, 2000, 2500, 3000, 3750, 4500] },
  vw_14tsi: { torque: [250, 2500], power: [110, 5500], rpms: [1250, 1500, 2000, 2500, 3500, 4500, 5500, 6000], enrich: 4500 },
  honda_cbr600rr: { torque: [66, 11250], power: [88, 13500], rpms: [6000, 8000, 10000, 11250, 12500, 13500, 14500] },
  cosworth_ca2006: { torque: [291, 17000], power: [563, 19250], rpms: [12000, 15000, 17000, 19250, 20000] },
  cosworth_tj2005: { torque: [0, 0], power: [680, 18750], rpms: [12000, 15000, 17000, 18750, 19500] },
  honda_ra121e: { torque: [0, 0], power: [541, 13500], rpms: [9000, 11000, 12500, 13500, 14500] },
};
/** An ECU map that asks for the same angle everywhere. */
const flat = (z: number) => ({ x: [0], y: [0], z: [[z]] });
// --ecu: run each point with the preset's own ECU (maps + knock control) instead of sweeping.
const ecuMode = process.argv.includes('--ecu');
process.argv = process.argv.filter((a) => a !== '--ecu');
const only = process.argv[2];
/** Optional single speed, to run the points of one engine in parallel. */
const onlyRpm = process.argv[3] ? Number(process.argv[3]) : undefined;
for (const [id, R] of Object.entries(REFS)) {
  if (only && id !== only) continue;
  for (const rpm of R.rpms) {
    if (onlyRpm && rpm !== onlyRpm) continue;
    let best: any = null, mbt: any = null;
    const diesel = PRESETS[id].fuel.id === 'diesel';
    if (ecuMode) {
      const e: any = structuredClone(PRESETS[id]);
      e.operating = { rpm, throttle: 1 }; e.ambient = { pressure: 99000, temperature: 298 };
      const r: any = simulate(e, { trace: false });
      const kw = (r.torque * rpm * Math.PI) / 30000;
      const ec = r.ecu ?? {};
      console.log(id, rpm, 'ECU', r.torque.toFixed(1), 'N·m', kw.toFixed(1), 'kW', diesel ? `SOI ${ec.injectionStart?.toFixed(1)}` : `spark ${ec.spark?.toFixed(1)} (map ${ec.sparkMap?.toFixed(1)} − ${ec.knockRetard})`, 'λ', r.emissions.lambda.toFixed(2), 'boost', ((r.turbo?.boost ?? 0) / 1e5).toFixed(2), 'pMax', (r.pMax / 1e5).toFixed(0), 'knock', r.knock.occurs, r.cycles + 'c');
      continue;
    }
    if (diesel) {
      for (let soi = 0; soi <= 28; soi += 2) {
        const e: any = structuredClone(PRESETS[id]);
        e.operating = { rpm, throttle: 1 }; e.ambient = { pressure: 99000, temperature: 298 };
        e.diesel = { ...e.diesel, injectionStart: soi };
        if (e.ecu) e.ecu.injection = flat(soi);
        const r: any = simulate(e, { trace: false });
        if (!mbt || r.torque > mbt.torque) mbt = { adv: soi, torque: r.torque, knock: false };
        if (r.pMax < 190.5e5 && (!best || r.torque > best.torque)) best = { adv: soi, torque: r.torque, ve: r.volumetricEfficiency, bsfc: r.bsfc, fmep: r.fmep / 1e5, pmep: r.pmep / 1e5, boost: r.turbo?.boost, lambda: r.emissions.lambda, nox: r.emissions.engineOut.nox, pm: r.emissions.engineOut.pm };
        if (r.torque < mbt.torque * 0.97 && soi > mbt.adv) break;
      }
      const kw = best ? (best.torque * rpm * Math.PI) / 30000 : NaN;
      console.log(id, rpm, 'pMax<190', best?.torque.toFixed(1), 'N·m', kw.toFixed(1), 'kW @ SOI', best?.adv, 'VE', best?.ve.toFixed(3), 'bsfc', best?.bsfc.toFixed(0), 'λ', best?.lambda.toFixed(2), `boost ${(best?.boost / 1e5).toFixed(2)}`, 'NOx', best?.nox.toFixed(1), 'PM', best?.pm.toFixed(3), '| best', mbt.torque.toFixed(1), '@', mbt.adv);
      continue;
    }
    for (let adv = PRESETS[id].turbo?.enabled ? -20 : 0; adv <= 44; adv += 4) {
      const e: any = structuredClone(PRESETS[id]);
      e.operating = { rpm, throttle: 1 }; e.ambient = { pressure: 99000, temperature: 298 };
      if (R.enrich && rpm >= R.enrich) e.fuel.equivalenceRatio = 1 / 0.9;
      e.egr = { ...e.egr, opening: 0 };
      e.combustion = { ...e.combustion, sparkAdvance: adv };
      if (e.ecu) { e.ecu.spark = flat(adv); e.ecu.knockControl = false; }
      const r: any = simulate(e, { trace: false });
      if (!mbt || r.torque > mbt.torque) mbt = { adv, torque: r.torque, knock: r.knock.occurs };
      if (!r.knock.occurs && (!best || r.torque > best.torque)) best = { adv, torque: r.torque, ve: r.volumetricEfficiency, bsfc: r.bsfc, fmep: r.fmep / 1e5, pmep: r.pmep / 1e5, boost: r.turbo?.boost };
      if (r.torque < mbt.torque * 0.97 && adv > mbt.adv) break;
    }
    const kw = best ? (best.torque * rpm * Math.PI) / 30000 : NaN;
    console.log(id, rpm, 'knockLimited', best?.torque.toFixed(1), 'N·m', kw.toFixed(1), 'kW @', best?.adv, 'VE', best?.ve.toFixed(3), 'bsfc', best?.bsfc.toFixed(0), 'FMEP', best?.fmep.toFixed(2), 'PMEP', best?.pmep.toFixed(2), best?.boost !== undefined ? `boost ${(best.boost / 1e5).toFixed(2)}` : '', '| MBT', mbt.torque.toFixed(1), '@', mbt.adv, mbt.knock ? 'knocks' : '');
  }
  console.log(`${id}: published ${R.torque[0] ? `${R.torque[0]} N·m @ ${R.torque[1]} rpm, ` : ''}${R.power[0]} kW @ ${R.power[1]} rpm`);
}
