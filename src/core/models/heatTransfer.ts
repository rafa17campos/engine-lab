/** In-cylinder wall heat transfer models (swappable). */
export interface HeatTransferInput {
  /** Bore, m, to the -0.2. */
  borePower: number;
  /** Mean piston speed, m/s. */
  meanPistonSpeed: number;
  p: number;
  T: number;
  wallArea: number;
  wallTemperature: number;
  /** 'exchange' while a valve is open, 'compression' before ignition, 'combustion' after. */
  phase: 'exchange' | 'compression' | 'combustion';
  /** Woschni combustion term inputs: state at intake valve closing and motored pressure now. */
  displaced: number;
  ivc?: { p: number; T: number; V: number };
  motoredPressure?: number;
}

export interface HeatTransferModel {
  id: string;
  /** Heat flow from gas to walls, W (positive = loss). */
  heatLoss(i: HeatTransferInput): number;
}

export const adiabatic: HeatTransferModel = { id: 'adiabatic', heatLoss: () => 0 };

/** Woschni (1967) correlation, the classic choice for spark-ignition and diesel engines. */
export function woschni(multiplier = 1): HeatTransferModel {
  return {
    id: 'woschni',
    heatLoss(i) {
      const c1 = i.phase === 'exchange' ? 6.18 : 2.28;
      let w = c1 * i.meanPistonSpeed;
      if (i.phase === 'combustion' && i.ivc && i.motoredPressure !== undefined) {
        w += 3.24e-3 * ((i.displaced * i.ivc.T) / (i.ivc.p * i.ivc.V)) * Math.max(i.p - i.motoredPressure, 0);
      }
      const h = 3.26 * i.borePower * Math.pow((i.p / 1000) * w, 0.8) * Math.pow(i.T, -0.55);
      return multiplier * h * i.wallArea * (i.T - i.wallTemperature);
    },
  };
}
