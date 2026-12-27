import type { CycleResult } from '../../core/simulator';
import { num } from '../format';

const HP_PER_W = 1 / 735.5;

/** The three figures of the simple mode, as text, and what each is for the experiments' tables. */
export interface Figures {
  force: string;
  power: string;
  /** Litres of every ten whose energy reaches the crankshaft (brake efficiency). */
  fuel: string;
}

export const horsepower = (r: CycleResult) => r.power * HP_PER_W;
/** None below zero: an engine that brakes puts nothing to use. */
export const litresOfTen = (r: CycleResult) => 10 * Math.max(r.brakeEfficiency, 0);
/** Small engines and light loads need the decimal; in the hundreds it is noise. */
const digits = (v: number) => (Math.abs(v) < 100 ? 1 : 0);

export const figures = (r: CycleResult): Figures => ({
  force: num(r.torque, digits(r.torque)),
  power: num(horsepower(r), digits(horsepower(r))),
  fuel: num(litresOfTen(r), 1),
});

/** The figures an experiment's text can name. */
export function experimentValues(before: CycleResult, after: CycleResult): Record<string, string> {
  const b = figures(before), a = figures(after);
  const change = (pick: (r: CycleResult) => number) => 100 * (pick(after) / pick(before) - 1);
  const force = change((r) => r.torque), power = change((r) => r.power);
  return {
    forceBefore: b.force, forceAfter: a.force, powerBefore: b.power, powerAfter: a.power, fuelBefore: b.fuel, fuelAfter: a.fuel,
    forceLoss: num(-force), forceGain: num(force), forceShare: num(100 + force), powerLoss: num(-power),
    heldBefore: num(before.ecu?.knockRetard ?? 0), held: num(after.ecu?.knockRetard ?? 0),
    peakBefore: num(before.pMax / 1e5), peakAfter: num(after.pMax / 1e5),
  };
}
