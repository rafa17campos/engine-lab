import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';

/** The 1.4 TSI at one operating point, for the turbo tests. */
export const at = (rpm: number, throttle = 1, vgt = false) => {
  const e = cloneConfig(PRESETS.vw_14tsi);
  e.operating = { rpm, throttle };
  e.turbo = { ...e.turbo!, variableGeometry: vgt };
  return e;
};
