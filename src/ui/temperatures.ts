import { EngineConfig } from '../core/config';
import { CycleResult } from '../core/simulator';

export type TemperatureId = 'ambient' | 'compressor' | 'intercooler' | 'manifold' | 'trapped' | 'peakGas' | 'burned' | 'flame' | 'exhaust' | 'walls';

/** The temperatures along the gas's way through the engine, in order, K (what applies to this engine). */
export function temperatures(r: CycleResult, e: EngineConfig): { id: TemperatureId; kelvin: number }[] {
  const out: { id: TemperatureId; kelvin: number }[] = [{ id: 'ambient', kelvin: e.ambient.temperature }];
  if (r.turbo) {
    out.push({ id: 'compressor', kelvin: r.turbo.compressorOutletT });
    if (e.turbo?.intercooler) out.push({ id: 'intercooler', kelvin: r.turbo.chargeT });
  }
  out.push({ id: 'manifold', kelvin: r.meanIntakeTemperature }, { id: 'trapped', kelvin: r.trapped.T }, { id: 'peakGas', kelvin: r.peakGasTemperature });
  if (r.diesel) out.push({ id: 'flame', kelvin: r.diesel.flameTemperature });
  else if (r.peakBurnedTemperature > 0) out.push({ id: 'burned', kelvin: r.peakBurnedTemperature });
  out.push({ id: 'exhaust', kelvin: r.meanExhaustTemperature }, { id: 'walls', kelvin: e.heatTransfer.wallTemperature });
  return out;
}
