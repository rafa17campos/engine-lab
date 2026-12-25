/**
 * Quasi-steady compressible flow through a restriction (isentropic nozzle with a
 * discharge coefficient already folded into the area). Returns kg/s, positive from
 * upstream to downstream. Near pressure ratio 1 the curve is linearised to avoid the
 * infinite slope that makes ODE solvers chatter.
 */
export function orificeMassFlow(area: number, pUp: number, tUp: number, rUp: number, gamma: number, pDown: number): number {
  if (area <= 0 || pUp <= 0) return 0;
  const pr = pDown / pUp;
  const g = gamma;
  const base = (area * pUp) / Math.sqrt(rUp * tUp);
  // No gas chokes above a pressure ratio of 0.61 (0.607 as gamma goes to 1).
  if (pr < 0.61) {
    const b = 2 / (g + 1);
    const crit = Math.pow(b, g / (g - 1));
    // Sonic: sqrt(g) b^((g+1)/(2(g-1))), written with the power already at hand.
    if (pr <= crit) return base * Math.sqrt(g * b) * (crit / b);
  }
  const psi = (x: number) => {
    const y = Math.pow(x, 1 / g);
    return Math.sqrt(Math.max(((2 * g) / (g - 1)) * (y * y - x * y), 0));
  };
  const LIN = 0.98;
  if (pr > LIN) return base * psi(LIN) * ((1 - pr) / (1 - LIN));
  return base * psi(pr);
}

/** Throttle plate open area for an opening of 0..1 (plate closes at 7 deg). */
/**
 * Idle air bypass per unit of displacement, m^2 per m^3: what lets a warm engine idle
 * around 800 rpm with the plate shut. Sized by displacement, not throttle bore, so a
 * small engine with big throttles can still idle.
 */
export const IDLE_BYPASS_PER_DISPLACEMENT = 5.6e-3;

export function throttleArea(diameter: number, opening: number, displacement: number): number {
  const phi0 = (7 * Math.PI) / 180;
  const phi = phi0 + Math.min(Math.max(opening, 0), 1) * (Math.PI / 2 - phi0);
  const full = (Math.PI / 4) * diameter * diameter;
  const leak = IDLE_BYPASS_PER_DISPLACEMENT * displacement; // idle air bypass / plate leakage
  return Math.max(full * (1 - Math.cos(phi) / Math.cos(phi0)), 0) + leak;
}
