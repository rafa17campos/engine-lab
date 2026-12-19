/**
 * Douaud-Eyzat end-gas autoignition delay, s. Used in the Livengood-Wu integral:
 * knock when the integral of dt/tau reaches 1 before the flame consumes the end gas.
 * Calibrated on one engine, so treat its verdict as qualitative.
 */
export function autoignitionDelay(octane: number, p: number, Tu: number): number {
  return 17.68e-3 * Math.pow(octane / 100, 3.402) * Math.pow(p / 101325, -1.7) * Math.exp(3800 / Tu);
}
