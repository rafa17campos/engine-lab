import type { EngineConfig } from '../src/core/config';
import type { CycleResult } from '../src/core/simulator';

const A = Array.from({ length: 720 }, (_, i) => i);
const bump = (c: number, w: number, k: number) => A.map((d) => k * Math.exp(-(((d - c) / w) ** 2)));
/** What an engine gives at a point, made up: a petrol engine that runs well, whatever `e` is. No engine runs. */
export const madeUp = (e: EngineConfig, rpm = e.operating.rpm): CycleResult => {
  const shape = 1 - ((rpm - 4000) / 9000) ** 2, torque = 200 * shape, power = (torque * rpm * Math.PI) / 30, set = { co: 3, hc: 1, nox: 4, pm: 0.1 };
  return {
    rpm, throttle: e.operating.throttle, cycles: 9, converged: true, displacement: 0.002, imepGross: 12e5, imepNet: 11.5e5, pmep: -0.5e5, fmep: 1.2e5, bmep: 10e5, torque, power, airPerCycle: 5e-4, fuelPerCycle: 3.4e-5,
    volumetricEfficiency: 0.9, trappedMass: 5.5e-4, trappedFuel: 3.4e-5, residualFraction: 0.06, indicatedEfficiency: 0.38, brakeEfficiency: 0.34, bsfc: 245, pMax: 65e5, pMaxAngle: 14, burnDuration: 50, ca10: -5, ca50: 9, ca90: 28,
    burnedAtExhaustOpen: 1, meanPistonSpeed: 9, sparkAngle: -20, knock: { occurs: false, integral: 0.6 }, ecu: { spark: 20, sparkMap: 20, knockRetard: 0, phi: 1, charge: 0.8, knockSettled: true, fuelCut: false },
    meanIntakePressure: 95e3, meanExhaustTemperature: 950, meanIntakeTemperature: 305, peakGasTemperature: 2400, peakBurnedTemperature: 2700, wallTemperature: 430,
    emissions: { engineOut: set, tailpipe: set, ppm: { co: 5000, hc: 900, nox: 1500 }, co2: 750, grams: { engineOut: set, tailpipe: set }, catalyst: { conversion: { co: 0.97, hc: 0.95, nox: 0.96 }, lightOff: 1 }, pressureDrop: { catalyst: 1000, filter: 0 }, lambda: 1 },
    egrRate: 0, turbo: e.turbo?.enabled ? { speed: 150000, tipSpeed: 400, boost: 0.8e5, target: 0.8e5, wastegate: 0.3, compressorEfficiency: 0.72, chokeShare: 0.6, inletPressure: 1e5, compressorOutletT: 380, chargeT: 315, turbinePower: 9000, compressorPower: 9000, exhaustBackpressure: 0.7e5 } : undefined,
    energy: { fuel: 1, brake: 0.34, friction: 0.05, pumping: 0.02, wallHeat: 0.25, coolerHeat: 0, exhaustPipeHeat: 0.02, exhaust: 0.34, closureError: 1e-4, massClosureError: 1e-5 }, lhv: 43e6,
    trapped: { masses: [1e-4, 1e-4, 1e-4, 1e-4], U: 100, T: 380, p: 1e5, V: 5e-4, theta: -140 },
    trace: {
      theta: A, volume: A.map((d) => 3e-4 - 2.5e-4 * Math.cos((d * Math.PI) / 180)), pressure: bump(374, 40, 64e5).map((p) => p + 1e5), temperature: bump(385, 60, 2000).map((x) => x + 400), burned: A.map((d) => Math.max(0, Math.min(1, (d - 345) / 50))), burnedGas: A.map((d) => (d > 345 ? 1 : 0.06)),
      liftIntake: bump(110, 50, 0.009), liftExhaust: bump(610, 50, 0.009), flowIntake: bump(110, 50, 0.05), flowExhaust: bump(600, 50, 0.05), heatLoss: bump(380, 40, 40), intakePressure: A.map(() => 95e3), exhaustPressure: A.map(() => 105e3), tailpipeFlow: bump(600, 60, 0.04), intakePortPressure: A.map(() => 95e3), exhaustPortPressure: bump(560, 50, 4e4).map((p) => p + 1e5), exhaustValveFlowTotal: bump(600, 50, 0.05),
    },
  };
};
