import { defaultEcu, lookup1D } from '../ecu';
import { EngineConfig, RACING_FILTER_DROP, WALL_DATA } from '../config';

const mm = (v: number) => v / 1000;
const cc = (v: number) => v * 1e-6;

const base = {
  fuel: { id: 'gasoline', equivalenceRatio: 1, octane: 95, injection: 'port' as const },
  combustion: { model: 'wiebe' as const, sparkAdvance: 18, burnDuration: 50, wiebeA: 5, wiebeM: 2, efficiency: 0.97 },
  // Calibrated against production naturally aspirated engines (a 2.0 L gives ~12.4 bar peak
  // BMEP and ~232 g/kWh at 3000 rpm full load): Woschni x1.4 stands in for the losses a
  // single zone misses (dissociation, crevices, blow-by, cycle-to-cycle variation), and the
  // friction includes accessories (oil and water pumps, alternator).
  heatTransfer: { model: 'woschni' as const, wallTemperature: 450, multiplier: 1.4, conductance: WALL_DATA.conductance },
  friction: { a: 0.45, b: 0.005, c: 0.08, d: 0.0009 },
  ambient: { pressure: 101325, temperature: 298 },
  egr: { opening: 0, diameter: mm(16), cooled: true },
  // Douaud-Eyzat (1978) is pessimistic for modern chambers: x1.5 puts the knock limit of
  // production engines a few degrees short of MBT at low rpm and near MBT at mid rpm.
  knock: { delayMultiplier: 1.5 },
  operating: { rpm: 3000, throttle: 1 },
};

/**
 * Oil jets under the pistons. The SkyActiv-G has them (trade press); the turbo engines, the
 * motorcycles and the F1 engines are taken to, as such engines usually do.
 */
const oilJets = { ...base.heatTransfer, conductance: WALL_DATA.conductanceJets };

/** Generic modern 2.0 L naturally aspirated 16-valve four (square bore/stroke). */
export const INLINE4_2L: EngineConfig = {
  ...base,
  name: 'inline4_2l',
  aftertreatment: { catalyst: true, filter: false, sootLoad: 0 },
  cylinders: { count: 4, bore: mm(86), stroke: mm(86), rodLength: mm(143), compressionRatio: 11, firingOrder: [1, 3, 4, 2] },
  intakeValve: { count: 2, diameter: mm(34), maxLift: mm(10), open: 10, close: 45, cd: 0.65 },
  exhaustValve: { count: 2, diameter: mm(29), maxLift: mm(9.5), open: 45, close: 10, cd: 0.65 },
  intake: { plenumVolume: cc(4000), throttleDiameter: mm(60), runnerLength: mm(330), runnerDiameter: mm(38) },
  exhaust: { plenumVolume: cc(4000), tailpipeDiameter: mm(55), runnerLength: mm(450), runnerDiameter: mm(35) },
  combustion: { ...base.combustion, sparkAdvance: 12 },
};

/** Single-cylinder 500 cc, two valves, the clearest engine to learn on. */
export const SINGLE_500: EngineConfig = {
  ...base,
  name: 'single_500',
  cylinders: { count: 1, bore: mm(92), stroke: mm(75), rodLength: mm(135), compressionRatio: 10.5, firingOrder: [1] },
  intakeValve: { count: 1, diameter: mm(42), maxLift: mm(10), open: 10, close: 45, cd: 0.65 },
  exhaustValve: { count: 1, diameter: mm(36), maxLift: mm(9.5), open: 45, close: 10, cd: 0.65 },
  intake: { plenumVolume: cc(2000), throttleDiameter: mm(40), runnerLength: mm(300), runnerDiameter: mm(40) },
  exhaust: { plenumVolume: cc(2500), tailpipeDiameter: mm(38), runnerLength: mm(600), runnerDiameter: mm(38) },
  combustion: { ...base.combustion, sparkAdvance: 14 },
};

/** Sports-bike 600 cc four: tiny oversquare cylinders, wild cams, revs to the moon. */
export const MOTO_600: EngineConfig = {
  ...base,
  name: 'moto_600',
  aftertreatment: { catalyst: true, filter: false, sootLoad: 0 },
  cylinders: { count: 4, bore: mm(67), stroke: mm(42.5), rodLength: mm(95), compressionRatio: 12.8, firingOrder: [1, 2, 4, 3] },
  intakeValve: { count: 2, diameter: mm(27), maxLift: mm(8.5), open: 35, close: 65, cd: 0.65 },
  exhaustValve: { count: 2, diameter: mm(22.5), maxLift: mm(7.5), open: 60, close: 30, cd: 0.65 },
  intake: { plenumVolume: cc(3000), throttleDiameter: mm(70), runnerLength: mm(140), runnerDiameter: mm(34) },
  exhaust: { plenumVolume: cc(3000), tailpipeDiameter: mm(55), runnerLength: mm(550), runnerDiameter: mm(32) },
  fuel: { ...base.fuel, equivalenceRatio: 1 / 0.9, octane: 98 },
  heatTransfer: oilJets,
  combustion: { ...base.combustion, sparkAdvance: 28 },
  operating: { rpm: 10000, throttle: 1 },
};

/** Downsized 1.0 L three cruising in town: long stroke, part throttle, cooled EGR. */
export const CITY_1000: EngineConfig = {
  ...base,
  name: 'city_1000',
  cylinders: { count: 3, bore: mm(71.9), stroke: mm(82), rodLength: mm(137), compressionRatio: 10.5, firingOrder: [1, 2, 3] },
  intakeValve: { count: 2, diameter: mm(28), maxLift: mm(8), open: 5, close: 40, cd: 0.65 },
  exhaustValve: { count: 2, diameter: mm(24), maxLift: mm(7.5), open: 40, close: 5, cd: 0.65 },
  intake: { plenumVolume: cc(2500), throttleDiameter: mm(45), runnerLength: mm(380), runnerDiameter: mm(32) },
  exhaust: { plenumVolume: cc(3000), tailpipeDiameter: mm(45), runnerLength: mm(300), runnerDiameter: mm(32) },
  egr: { opening: 0.2, diameter: mm(16), cooled: true },
  fuel: { ...base.fuel, injection: 'direct' },
  aftertreatment: { catalyst: true, filter: true, sootLoad: 0.5 },
  combustion: { ...base.combustion, sparkAdvance: 20 },
  operating: { rpm: 2500, throttle: 0.14 },
};

// ---------------------------------------------------------------------------
// Presets: production and racing engines with their published figures. Bore, stroke,
// compression and ratings are the makers' (or, for F1, the best published estimates);
// valve sizes, cam timing and pipes are typical values where unpublished, adjusted so the
// simulated curves land near the ratings (see scripts/compare-real-engines.ts).

/** Yamaha SR500 (1978-1999): air-cooled two-valve single. 24 kW @ 6500, 36 N·m @ 5500. */
export const YAMAHA_SR500: EngineConfig = {
  ...base,
  name: 'yamaha_sr500',
  cylinders: { count: 1, bore: mm(87), stroke: mm(84), rodLength: mm(140), compressionRatio: 9, firingOrder: [1] },
  intakeValve: { count: 1, diameter: mm(41), maxLift: mm(9.5), open: 30, close: 65, cd: 0.65 },
  exhaustValve: { count: 1, diameter: mm(35), maxLift: mm(9), open: 65, close: 30, cd: 0.65 },
  intake: { plenumVolume: cc(2000), throttleDiameter: mm(38), runnerLength: mm(300), runnerDiameter: mm(34) },
  exhaust: { plenumVolume: cc(2500), tailpipeDiameter: mm(45), runnerLength: mm(800), runnerDiameter: mm(38) },
  // Air-cooled: no coolant at a known temperature to balance with, so fixed walls, hotter than a water-cooled engine's.
  heatTransfer: { model: 'woschni', wallTemperature: 480, multiplier: 1.4 },
  fuel: { ...base.fuel, octane: 91 },
  combustion: { ...base.combustion, sparkAdvance: 14 },
};

/** Mazda SkyActiv-G 2.0 (MX-5, 2019): 13:1 compression. 135 kW @ 7000, 205 N·m @ 4000. */
export const MAZDA_SKYACTIV_20: EngineConfig = {
  ...base,
  name: 'mazda_skyactiv_20',
  // Cam phasers, dual sequential valve timing (S-VT): cam card = parked position.
  vvt: { intake: 50, exhaust: 40 },
  aftertreatment: { catalyst: true, filter: false, sootLoad: 0 },
  cylinders: { count: 4, bore: mm(83.5), stroke: mm(91.2), rodLength: mm(150), compressionRatio: 13, firingOrder: [1, 3, 4, 2] },
  intakeValve: { count: 2, diameter: mm(34), maxLift: mm(10), open: 10, close: 55, cd: 0.65 },
  exhaustValve: { count: 2, diameter: mm(28), maxLift: mm(9.5), open: 45, close: 10, cd: 0.65 },
  intake: { plenumVolume: cc(4000), throttleDiameter: mm(60), runnerLength: mm(400), runnerDiameter: mm(40) },
  exhaust: { plenumVolume: cc(3000), tailpipeDiameter: mm(55), runnerLength: mm(600), runnerDiameter: mm(36) },
  fuel: { ...base.fuel, injection: 'direct' },
  heatTransfer: oilJets,
  combustion: { ...base.combustion, sparkAdvance: 8 },
};

/** Toyota 1KR-FE 1.0 three (Aygo, Yaris), here cruising in town with cooled EGR. 52 kW @ 6000, 94 N·m @ 3600. */
export const TOYOTA_1KR: EngineConfig = {
  ...base,
  name: 'toyota_1kr',
  // Cam phasers, VVT-i on the intake cam: cam card = parked position.
  vvt: { intake: 45, exhaust: 0 },
  aftertreatment: { catalyst: true, filter: false, sootLoad: 0 },
  cylinders: { count: 3, bore: mm(71), stroke: mm(84), rodLength: mm(130), compressionRatio: 10.5, firingOrder: [1, 2, 3] },
  intakeValve: { count: 2, diameter: mm(26), maxLift: mm(7.5), open: 10, close: 40, cd: 0.65 },
  exhaustValve: { count: 2, diameter: mm(22), maxLift: mm(7.2), open: 40, close: 5, cd: 0.65 },
  intake: { plenumVolume: cc(2500), throttleDiameter: mm(45), runnerLength: mm(380), runnerDiameter: mm(30) },
  exhaust: { plenumVolume: cc(2500), tailpipeDiameter: mm(45), runnerLength: mm(250), runnerDiameter: mm(30) },
  egr: { opening: 0.2, diameter: mm(16), cooled: true },
  fuel: { ...base.fuel, octane: 91 },
  combustion: { ...base.combustion, sparkAdvance: 20 },
  operating: { rpm: 2500, throttle: 0.14 },
};

/** Honda CBR600RR (2013): sports-bike four. 88 kW @ 13,500, 66 N·m @ 11,250. */
export const HONDA_CBR600RR: EngineConfig = {
  ...MOTO_600,
  name: 'honda_cbr600rr',
  cylinders: { ...MOTO_600.cylinders, compressionRatio: 12.2 },
  fuel: { ...MOTO_600.fuel, octane: 95 },
};

/** VW 1.4 TSI EA211 (150 PS): turbo, direct injection. 250 N·m @ 1500-3500, 110 kW @ 5000-6000. */
export const VW_14TSI: EngineConfig = {
  ...base,
  name: 'vw_14tsi',
  // Cam phasers, intake and exhaust cam adjusters: cam card = parked position.
  vvt: { intake: 50, exhaust: 40 },
  aftertreatment: { catalyst: true, filter: true, sootLoad: 0.5 },
  cylinders: { count: 4, bore: mm(74.5), stroke: mm(80), rodLength: mm(140), compressionRatio: 10, firingOrder: [1, 3, 4, 2] },
  intakeValve: { count: 2, diameter: mm(29), maxLift: mm(8.5), open: 5, close: 40, cd: 0.65 },
  exhaustValve: { count: 2, diameter: mm(25), maxLift: mm(8.5), open: 40, close: 5, cd: 0.65 },
  intake: { plenumVolume: cc(3000), throttleDiameter: mm(50), runnerLength: mm(250), runnerDiameter: mm(32) },
  exhaust: { plenumVolume: cc(1500), tailpipeDiameter: mm(50), runnerLength: mm(150), runnerDiameter: mm(32) },
  // Compressor inducer 31.3 mm (catalogue data for the IHI turbo): trim 61 on the 40 mm wheel.
  // The wide road map: on the GT2052's the full-load line at 2000 rpm sits past surge, which a
  // production match never does.
  turbo: { enabled: true, boost: 1e5, turbineDiameter: mm(18), compressorDiameter: mm(40), intercooler: true, compressor: 'wide', compressorTrim: 61 },
  heatTransfer: oilJets,
  fuel: { ...base.fuel, injection: 'direct' },
  // Fast-burning high-tumble chamber; at full boost and low rpm the spark goes after TDC.
  combustion: { ...base.combustion, sparkAdvance: -8, burnDuration: 38 },
  operating: { rpm: 2500, throttle: 1 },
};

/**
 * VW EA211 evo 1.5 TSI, first evo (Cupra León ST 1.5 eTSI 150, 2023): 1.5 L four, 10.5:1,
 * wastegate turbo, 350 bar direct injection. 150 PS (110 kW) @ 5000-6000,
 * 250 N·m @ 1500-3500. Otto cycle: of the first evo, only the 96 kW four (with a
 * variable-geometry turbo and 12.5:1) and the three cylinder run the Miller cycle (Volkswagen
 * press release, 2016), so the intake cam is the 1.4 TSI's (EA211 family). The 48 V
 * mild-hybrid belt starter is not modelled.
 */
export const VW_15ETSI: EngineConfig = {
  ...base,
  name: 'vw_15etsi',
  // Cam phasers, intake and exhaust cam adjusters: cam card = parked position.
  vvt: { intake: 50, exhaust: 40 },
  aftertreatment: { catalyst: true, filter: true, sootLoad: 0.5 },
  cylinders: { count: 4, bore: mm(74.5), stroke: mm(85.9), rodLength: mm(140), compressionRatio: 10.5, firingOrder: [1, 3, 4, 2] },
  intakeValve: { count: 2, diameter: mm(28), maxLift: mm(8.5), open: 5, close: 40, cd: 0.65 },
  exhaustValve: { count: 2, diameter: mm(24.5), maxLift: mm(8.5), open: 40, close: 5, cd: 0.65 },
  intake: { plenumVolume: cc(3000), throttleDiameter: mm(50), runnerLength: mm(250), runnerDiameter: mm(32) },
  exhaust: { plenumVolume: cc(1500), tailpipeDiameter: mm(50), runnerLength: mm(150), runnerDiameter: mm(32) },
  // Compressor inducer 33.85 mm (catalogue data): trim 65 on the 42 mm wheel; the wide road
  // map, as on the 1.4 TSI.
  turbo: { enabled: true, boost: 0.9e5, turbineDiameter: mm(20), compressorDiameter: mm(42), intercooler: true, compressor: 'wide', compressorTrim: 65 },
  heatTransfer: oilJets,
  fuel: { ...base.fuel, injection: 'direct' },
  // Knock-limited at full boost and mid rpm: the spark goes after TDC.
  combustion: { ...base.combustion, sparkAdvance: -8, burnDuration: 38 },
  operating: { rpm: 2500, throttle: 1 },
};

/**
 * VW EA211 evo2 1.5 TSI (Golf 8.5 1.5 eTSI 150, 2024): 1.5 L four, 12:1 (Škoda), Miller cycle,
 * variable-geometry turbo, 350 bar direct injection. 150 PS (110 kW) @ 5000-6000,
 * 250 N·m @ 1500-3500 (Volkswagen press release, 2021). The intake cam closes the valve
 * before BDC (Miller): the charge expands and cools before compression, so the high
 * compression ratio does not knock, and the turbo makes up the air. The turbo's wheel sizes
 * are not public: the first evo's are taken. Mild hybrid not modelled.
 */
export const VW_15TSI_EVO2: EngineConfig = {
  ...VW_15ETSI,
  name: 'vw_15tsi_evo2',
  cylinders: { ...VW_15ETSI.cylinders, compressionRatio: 12 },
  intakeValve: { ...VW_15ETSI.intakeValve, open: 0, close: -30 },
  turbo: { ...VW_15ETSI.turbo!, variableGeometry: true },
};

/**
 * PSA DW10CTED4 (Citroën C4 2.0 HDi 150, 2010-2014): 2.0 L common-rail diesel, 16 valves,
 * variable-geometry turbo with intercooler, cooled EGR. 150 PS (110 kW) @ 3750, 340 N·m @ 2000.
 * Diesel heads have small, low-lift valves and almost no overlap (the piston comes very
 * close to them at TDC); the swirl ports flow less than a petrol head's.
 */
export const PSA_DW10CTED4: EngineConfig = {
  ...base,
  name: 'psa_dw10cted4',
  aftertreatment: { catalyst: true, filter: true, sootLoad: 1, scr: false },
  cylinders: { count: 4, bore: mm(85), stroke: mm(88), rodLength: mm(145), compressionRatio: 16, firingOrder: [1, 3, 4, 2] },
  intakeValve: { count: 2, diameter: mm(25.6), maxLift: mm(8.5), open: 2, close: 32, cd: 0.6 },
  exhaustValve: { count: 2, diameter: mm(22.5), maxLift: mm(7.5), open: 45, close: 4, cd: 0.6 },
  intake: { plenumVolume: cc(2500), throttleDiameter: mm(60), runnerLength: mm(250), runnerDiameter: mm(32) },
  exhaust: { plenumVolume: cc(1500), tailpipeDiameter: mm(55), runnerLength: mm(150), runnerDiameter: mm(32) },
  // The compressor wheel is the real GTB1449VZL's size (36.4/49 mm, 55 trim), on the wide map
  // (no map of that turbo is public).
  turbo: { enabled: true, boost: 1.4e5, turbineDiameter: mm(22), compressorDiameter: mm(49), intercooler: true, variableGeometry: true, compressor: 'wide', compressorTrim: 55 },
  // High-pressure cooled EGR (manifold to intake, before the turbine): 15-25 % of the charge
  // at light load, none once the boost is above the manifold pressure.
  egr: { opening: 0.2, diameter: mm(25), cooled: true },
  fuel: { id: 'diesel', equivalenceRatio: 1 / 1.3, octane: 25, cetane: 52, injection: 'direct' },
  // Maximum rail pressure 2000 bar: secondary sources that agree (French Wikipedia's article on the
  // HDi, which gives 1650 for the earlier version, and a French technical test of the 163 hp one).
  // No document of the maker's was read.
  diesel: { injectionStart: 6, railPressure: 2000e5 },
  combustion: { ...base.combustion, efficiency: 0.99 },
  // Wall heat is plain Woschni: the x1.4 of the spark presets stands in for losses a diesel
  // barely has (fuel in the crevices, cycle-to-cycle variation, dissociation at lambda 1).
  // Friction is 0.65 of theirs, as measured on a common-rail diesel of the same years on an
  // engine bench (BMW N57, US EPA test data: fuel against BMEP at each speed, less the measured
  // pumping, gives 0.8 bar at 2000 rpm and 1.25 at 3750 at part load). With both, that engine's
  // full-load consumption comes out within 5 % (scripts/compare-n57.ts).
  heatTransfer: { ...oilJets, multiplier: 1 },
  friction: { a: 0.2925, b: 0.00325, c: 0.052, d: 0.000585 },
  operating: { rpm: 2000, throttle: 1 },
};

/**
 * Formula 1 engines. One throttle and one collector stand in for the individual throttle
 * barrels and the two banks, so the bore of each is the equivalent of all of them together.
 * Racing fuel, pneumatic valve springs, no aftertreatment.
 * Friction is the road presets' Chen-Flynn: at 22-26 m/s of mean piston speed it gives
 * 3.1-3.6 bar, 4-7 % under Blair's correlation for petrol engines with plain bearings
 * (1 bar + 0.105 bar per m/s; Design and Simulation of Four-Stroke Engines, 1999).
 * The wall heat multiplier (road engines) and the 480 K walls have no racing source: no
 * measured heat rejection of these engines was found (see the README).
 *
 * Breathing. Intake cam: the lift curve of the Honda RA808E of 2008; intake port: the flow of a high performance
 * head (both in valves.ts). Injectors in the air box, above the pipes, as in Honda's V8 (Nishimori et al., Honda R&D
 * Technical Review, F1 Special, 2009): all the evaporation heat is taken from the air, the upper bound. The same
 * review puts a road car's dry filter 4 kW under a racing one, some 0.6 %: the drop of filter and air box is of that
 * order here (0.65 % of the pressure at 25.5 m/s). That the Cosworths and the 1991 Honda shared all this is an assumption.
 *
 * Runner lengths: not published, so inferred. Their makers tuned them for power at the rated speed: of
 * all pairs (intake, exhaust), the one that gives this model the most power there, with the peak of the curve at that speed
 * (scripts/tune-runners.ts). They are the model's answer, not measurements.
 */
const f1 = {
  ...base,
  fuel: { ...base.fuel, equivalenceRatio: 1 / 0.88, octane: 100, injection: 'port' as const, airShare: 1 },
  heatTransfer: oilJets,
};

/**
 * Cosworth CA2006 (2006): 2.4 L 90° V8, flat-plane crank (as the 2006-2013 F1 V8s). About 755 bhp (563 kW) @ 19,250.
 * Intake valve diameter and lift and the compression ratio as published (Race Engine Technology
 * 20, 21 and 73, collected in Grand Prix Engines' Note 108); exhaust valves and pipe diameters are typical values but
 * for the intake pipe's, that measured on another Formula 1 engine of 300 cc a cylinder (Harrison and Dunkley, J. Sound
 * and Vibration 271, 2004), whose pipe was 150 mm long. The intake cam is that of the Honda RA808E (2008, same rules), 48 and 81
 * degrees seat to seat: placed so that it meets the published 19/64, whose lift is not stated, at 0.85 mm.
 */
export const COSWORTH_CA2006: EngineConfig = {
  ...f1,
  name: 'cosworth_ca2006',
  cylinders: { count: 8, bore: mm(98), stroke: mm(39.75), rodLength: mm(105), compressionRatio: 13.3, firingOrder: [1, 5, 2, 6, 4, 8, 3, 7], layout: { kind: 'v', bankAngle: 90, crank: 'shared' } },
  intakeValve: { count: 2, diameter: mm(41.3), maxLift: mm(16), open: 48, close: 81, cd: 0.65, cam: 'racing', port: 'racing' },
  exhaustValve: { count: 2, diameter: mm(33), maxLift: mm(11.5), open: 80, close: 50, cd: 0.65 },
  intake: { plenumVolume: cc(12000), throttleDiameter: mm(150), runnerLength: mm(110), runnerDiameter: mm(50), filterDrop: RACING_FILTER_DROP },
  exhaust: { plenumVolume: cc(4000), tailpipeDiameter: mm(110), runnerLength: mm(330), runnerDiameter: mm(44) },
  combustion: { ...base.combustion, sparkAdvance: 16, burnDuration: 35 },
  operating: { rpm: 17000, throttle: 1 },
};

/** Cosworth TJ2005 (2005): 3.0 L 72° V10. Over 900 bhp (about 680 kW) @ 18,500-19,000. */
export const COSWORTH_TJ2005: EngineConfig = {
  ...f1,
  name: 'cosworth_tj2005',
  cylinders: { count: 10, bore: mm(95), stroke: mm(42.3), rodLength: mm(108), compressionRatio: 13.5, firingOrder: [1, 6, 5, 10, 2, 7, 3, 8, 4, 9], layout: { kind: 'v', bankAngle: 90, crank: 'even' } },
  intakeValve: { count: 2, diameter: mm(39.5), maxLift: mm(13.8), open: 60, close: 85, cd: 0.65, cam: 'racing', port: 'racing' },
  exhaustValve: { count: 2, diameter: mm(32), maxLift: mm(11.2), open: 80, close: 50, cd: 0.65 },
  intake: { plenumVolume: cc(15000), throttleDiameter: mm(165), runnerLength: mm(110), runnerDiameter: mm(45), filterDrop: RACING_FILTER_DROP },
  exhaust: { plenumVolume: cc(5000), tailpipeDiameter: mm(120), runnerLength: mm(270), runnerDiameter: mm(43) },
  combustion: { ...base.combustion, sparkAdvance: 16, burnDuration: 35 },
  operating: { rpm: 17000, throttle: 1 },
};

/** Honda RA121E (1991, McLaren MP4/6): 3.5 L 60° V12. 735 PS (541 kW) @ 13,500. */
export const HONDA_RA121E: EngineConfig = {
  ...f1,
  name: 'honda_ra121e',
  cylinders: { count: 12, bore: mm(86.5), stroke: mm(49.6), rodLength: mm(115), compressionRatio: 12.5, firingOrder: [1, 7, 2, 8, 3, 9, 6, 12, 5, 11, 4, 10], layout: { kind: 'v', bankAngle: 60, crank: 'shared' } },
  intakeValve: { count: 2, diameter: mm(35), maxLift: mm(12), open: 50, close: 75, cd: 0.65, cam: 'racing', port: 'racing' },
  exhaustValve: { count: 2, diameter: mm(29), maxLift: mm(10), open: 70, close: 40, cd: 0.65 },
  intake: { plenumVolume: cc(15000), throttleDiameter: mm(160), runnerLength: mm(150), runnerDiameter: mm(40), filterDrop: RACING_FILTER_DROP },
  exhaust: { plenumVolume: cc(5000), tailpipeDiameter: mm(120), runnerLength: mm(450), runnerDiameter: mm(40) },
  combustion: { ...base.combustion, sparkAdvance: 18, burnDuration: 38 },
  operating: { rpm: 12000, throttle: 1 },
};

/**
 * ECU starting calibration per engine (see defaultEcu): rev limit, and for road petrol
 * engines the full-load enrichment their ECUs use at high speed (λ 0.9 from `enrich` rpm
 * upwards, at high charge) to keep exhaust valves and catalyst cool.
 */
const ECU_SETUP: Record<string, { revLimit: number; enrich?: number; boost?: [number, number][] }> = {
  yamaha_sr500: { revLimit: 7000, enrich: 5000 },
  mazda_skyactiv_20: { revLimit: 7500, enrich: 4500 },
  toyota_1kr: { revLimit: 6500, enrich: 4500 },
  // Boost tapers off at high speed, holding power near the rated 110 kW.
  vw_14tsi: { revLimit: 6500, enrich: 4500, boost: [[0, 1e5], [4000, 1e5], [4500, 0.9e5], [5000, 0.62e5], [5500, 0.5e5], [6000, 0.4e5], [6500, 0.34e5]] },
  // Euro 6d: λ 1 everywhere, no full-load enrichment. Without Miller the wastegate turbo's
  // 0.9 bar fills the engine past its rating above 4000 rpm: the boost tapers off, holding
  // power near the rated 110 kW (as on the 1.4 TSI).
  vw_15etsi: { revLimit: 6500, boost: [[0, 0.9e5], [4000, 0.9e5], [4500, 0.72e5], [5000, 0.52e5], [5500, 0.4e5], [6000, 0.31e5], [6500, 0.27e5]] },
  // Euro 6d / Euro 7 ready: λ 1 everywhere.
  vw_15tsi_evo2: { revLimit: 6500 },
  // Boost for the rated 340 N·m and 110 kW: it comes down from 2500 rpm to hold the power, and
  // leaves the turbo 50 m/s or more under its maximum tip speed. A real engine of this output
  // runs 0.15-0.2 bar more: the model fills the cylinders 5-10 % better than the measured
  // reference diesel (no heating of the charge in the intake ports, see the README).
  psa_dw10cted4: { revLimit: 4800, boost: [[0, 1.2e5], [2500, 1.2e5], [3000, 1.18e5], [3500, 1.1e5], [3750, 1.03e5], [4000, 0.95e5], [4500, 0.83e5], [4800, 0.78e5]] },
  honda_cbr600rr: { revLimit: 15000 },
  cosworth_ca2006: { revLimit: 20000 },
  cosworth_tj2005: { revLimit: 19500 },
  honda_ra121e: { revLimit: 14500 },
};

function withEcu(id: string, e: EngineConfig): EngineConfig {
  const setup = ECU_SETUP[id];
  const ecu = defaultEcu(e, { revLimit: setup.revLimit });
  if (setup.enrich !== undefined && ecu.lambda) {
    const base = 1 / e.fuel.equivalenceRatio;
    const L = ecu.lambda;
    L.z = L.y.map((c) => L.x.map((r) => (r >= setup.enrich! && c >= 0.8 ? Math.min(base, 0.9) : base)));
  }
  if (setup.boost && ecu.boost) {
    const pts = setup.boost;
    ecu.boost.z = ecu.boost.x.map((r) => lookup1D({ x: pts.map((p) => p[0]), z: pts.map((p) => p[1]) }, r));
  }
  return { ...e, ecu };
}

/** The engines offered in the app, in menu order. */
export const PRESETS: Record<string, EngineConfig> = {
  yamaha_sr500: withEcu('yamaha_sr500', YAMAHA_SR500),
  mazda_skyactiv_20: withEcu('mazda_skyactiv_20', MAZDA_SKYACTIV_20),
  toyota_1kr: withEcu('toyota_1kr', TOYOTA_1KR),
  vw_14tsi: withEcu('vw_14tsi', VW_14TSI),
  vw_15etsi: withEcu('vw_15etsi', VW_15ETSI),
  vw_15tsi_evo2: withEcu('vw_15tsi_evo2', VW_15TSI_EVO2),
  psa_dw10cted4: withEcu('psa_dw10cted4', PSA_DW10CTED4),
  honda_cbr600rr: withEcu('honda_cbr600rr', HONDA_CBR600RR),
  cosworth_ca2006: withEcu('cosworth_ca2006', COSWORTH_CA2006),
  cosworth_tj2005: withEcu('cosworth_tj2005', COSWORTH_TJ2005),
  honda_ra121e: withEcu('honda_ra121e', HONDA_RA121E),
};

/** Generic engines the tests are written against (not in the menu). */
export const REFERENCE_ENGINES: Record<string, EngineConfig> = { single_500: SINGLE_500, inline4_2l: INLINE4_2L, city_1000: CITY_1000, moto_600: MOTO_600 };
