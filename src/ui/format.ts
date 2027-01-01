import type { TFunction } from 'i18next';
import i18n from './i18n';

const cache = new Map<string, Intl.NumberFormat>();

/** Locale-aware number with a fixed number of decimals and a true minus sign. */
export function num(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return '—';
  const key = `${i18n.language}:${digits}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(i18n.language, { minimumFractionDigits: digits, maximumFractionDigits: digits });
    cache.set(key, f);
  }
  const out = f.format(v);
  // Values that round to zero must not keep the sign ("−0").
  return /^-0([.,]0*)?$/.test(out) ? out.slice(1) : out.replace('-', '−');
}

/** A power given in watts, in metric horsepower (CV, PS). */
export const inHorsepower = (watts: number) => watts / 735.5;

/** Signed number for changes, e.g. "+3,1" or "−0,4". */
export const signed = (v: number, digits = 0) => (v > 0 ? '+' : '') + num(v, digits);

/** The figures of a finding, a note or a remedy, for its text. */
export const figures = (values: Record<string, number> = {}): Record<string, string> => Object.fromEntries(Object.entries(values).map(([k, x]) => [k, num(x, Math.abs(x) < 10 ? 2 : 0)]));

/** The short name of a problem in a list; one without gets its text in the diagnosis, with its figures. */
export const problemName = (t: TFunction, id: string, values?: Record<string, number>): string =>
  t(`repair.problem.${id}`, { defaultValue: t(`diag.items.${id}`, { defaultValue: id, ...figures(values) }) });

/** A gear by its place: "3rd", "3ª". */
export const gearName = (t: TFunction, gear: number): string => t('drive.gearName', { count: gear, ordinal: true });

/** Temperature with Celsius first, e.g. "298 °C · 571 K". */
export const tempBoth = (kelvin: number) => `${num(kelvin - 273.15, 0)} °C · ${num(kelvin, 0)} K`;

/** Crank angle, e.g. "−8°" (no space before the degree sign). */
export const deg = (v: number, digits = 0) => `${num(v, digits)}°`;

export const pct = (v: number, digits = 1) => num(v * 100, digits);
