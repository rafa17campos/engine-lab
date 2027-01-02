import { cloneConfig, COMPRESSOR_DATA, COMPRESSOR_FAMILIES, CompressorCustom, compressorFamily, CompressorFamily, DEFAULT_DIESEL_INJECTION, EngineConfig, RACING_FILTER_DROP, setCylinderCount, WALL_DATA } from '../core/config';
import { canHaveBanks, firingIntervals, firingOffsets, Layout, setLayout } from '../core/layout';
import { defaultEcu, EcuConfig, ecuForFuel } from '../core/ecu';
import { valveFit, VALVES_FIT } from '../core/diagnostics';
import { PRESETS } from '../core/engines/presets';
import { FUELS } from '../core/thermo/fuels';
import { num, tempBoth } from './format';
import i18n from './i18n';

/** Settings the UI offers on top of the engine config. */
export interface Extras {
  frictionScale: number;
  altitude: number;
}

export interface UiState {
  presetId: string;
  config: EngineConfig;
  extras: Extras;
  /** The settings left behind when the fuel was switched, for switching back (`setFuel`). */
  otherFuel?: OtherFuel;
  /** What the options moved along with them, by control, for choosing the one before again (`setParam`). Not saved. */
  aside?: Record<string, Aside>;
}

/** An option changed: the one before, what it moved as it was with that one, and as it left it. */
export interface Aside { option: string; was: object; left: object }

export type OtherFuel = Pick<EngineConfig, 'fuel' | 'diesel' | 'ecu'>;

/**
 * The engine loaded, with the number of the visitor's own engine it is, once that has one. Every edit
 * carries it along, as it copies the engine it changes; what puts another engine in its place (a reset,
 * a preset, a file, a guide, a design) starts from a new one, without it. That is how the simple mode
 * tells a saved engine edited from another one, however alike.
 */
export type Loaded = UiState & { mine?: number };

/** Sidebar groups: what you drive, what the ECU sets, the hardware, then the model's own knobs. */
export type Group = 'drive' | 'ecu' | 'block' | 'head' | 'breathing' | 'turbo' | 'aftertreatment' | 'egr' | 'fuel' | 'ambient' | 'model';

/** 'advanced' parameters are model calibration rather than engine properties (hidden in a simplified mode). */
export type Level = 'basic' | 'advanced';

export interface SliderDef {
  kind: 'slider';
  key: string;
  group: Group;
  min: number;
  max: number;
  step: number;
  unit: string;
  get(s: UiState): number;
  set(s: UiState, v: number): void;
  digits?: number;
  level?: Level;
  /** Range seen in production engines, drawn as a band on the slider. */
  typical?: [number, number];
  /** Custom value text (replaces number + unit). */
  format?: (v: number) => string;
  /** Typical range that depends on the engine (e.g. diesel vs petrol). */
  typicalOf?: (s: UiState) => [number, number] | undefined;
  visible?: (s: UiState) => boolean;
  /** Translation key when it differs from `key` for this engine (e.g. the diesel pedal). */
  textKey?: (s: UiState) => string;
  /** The ECU sets this value: the control shows it but cannot change it. */
  ecuControlled?: (s: UiState) => boolean;
}

export interface SelectDef {
  kind: 'select';
  key: string;
  group: Group;
  options: string[];
  /** Show options as they are instead of translating `options.<value>`. */
  rawLabels?: boolean;
  level?: Level;
  get(s: UiState): string;
  set(s: UiState, v: string): void;
  visible?: (s: UiState) => boolean;
  textKey?: (s: UiState) => string;
  /** Options for this engine when they depend on it. */
  optionsOf?: (s: UiState) => string[];
  /** Translation key of an option for this engine, when not `options.<value>`. */
  optionKey?: (s: UiState, option: string) => string;
  /** What its options change besides themselves: choosing the one before again brings it back, unless something else has changed it. */
  moves?: {
    of: (c: EngineConfig) => object;
    put: (c: EngineConfig, was: any) => void;
  };
  /** A line under the control: a translation key and its values. */
  note?: (s: UiState) => [string, Record<string, string>] | undefined;
}

export type ParamDef = SliderDef | SelectDef;

const MM = 1000;
/** Turbo settings, or a turbo sized for this displacement (about 40 mm compressor wheel per 1.4 L). */
const turboOf = (s: UiState) => {
  if (s.config.turbo) return s.config.turbo;
  const c = s.config.cylinders;
  const scale = Math.sqrt((c.count * Math.PI * c.bore ** 2 * c.stroke) / 4 / 1.4e-3);
  return { enabled: false, boost: 1e5, turbineDiameter: 0.02 * scale, compressorDiameter: 0.04 * scale, intercooler: true, variableGeometry: false };
};
/** The turbo's kind of compressor, by default the one for its fuel. */
const familyOf = (s: UiState): CompressorFamily => compressorFamily(turboOf(s));
const hasCustom = (s: UiState): boolean => !!turboOf(s).compressorCustom;
type CustomKey = Exclude<keyof CompressorCustom, 'surgeFlow'>;
/** One figure of the turbo's own compressor: the kind's until it is moved. */
const customSlider = (key: string, field: CustomKey, min: number, max: number, step: number, unit: string, digits: number): SliderDef => ({
  ...slider(key, 'turbo', min, max, step, unit, (s) => turboOf(s).compressorCustom?.[field] ?? COMPRESSOR_DATA[familyOf(s)][field], (s, v) => setTurbo(s, { compressorCustom: { ...turboOf(s).compressorCustom, [field]: v } }), digits),
  visible: hasCustom,
});
const setTurbo = (s: UiState, patch: Partial<NonNullable<EngineConfig['turbo']>>) => (s.config.turbo = { ...turboOf(s), ...patch });
const atOf = (s: UiState) => s.config.aftertreatment ?? { catalyst: false, filter: false, sootLoad: 0 };
const egrOf = (s: UiState) => s.config.egr ?? { opening: 0, diameter: 0.016, cooled: true };
const CC = 1e6;
const layoutOf = (s: UiState): Layout => s.config.cylinders.layout ?? { kind: 'v', bankAngle: 90, crank: 'even' };
const isV = (s: UiState) => s.config.cylinders.layout?.kind === 'v' && canHaveBanks(s.config.cylinders.count);
/** The cylinders' layout, with the order they fire in. */
const layoutMoves: SelectDef['moves'] = {
  of: ({ cylinders: { firingOrder, layout } }) => ({ firingOrder, layout }),
  put: (c, { firingOrder, layout }) => Object.assign(c.cylinders, { firingOrder, layout }),
};
const VALVES = ['intakeValve', 'exhaustValve'] as const;
/** Compression-ignition engine (diesel). */
export const isDiesel = (s: UiState | EngineConfig) => !!FUELS[('config' in s ? s.config : s).fuel.id]?.compressionIgnition;
const petrolOnly = (s: UiState) => !isDiesel(s);
const hasWallHeat = (s: UiState) => s.config.heatTransfer.model === 'woschni';
const dieselOf = (s: UiState) => s.config.diesel ?? DEFAULT_DIESEL_INJECTION;
/** The ECU's maps set spark, mixture, boost and injection timing (their sliders hide). */
export const ecuOn = (s: UiState) => !!s.config.ecu?.enabled;
const manual = (s: UiState) => !ecuOn(s);

/** Octane numbers of a petrol: the range of its control. */
const PETROL_OCTANE = [85, 105] as const;

/**
 * What an engine with nothing kept aside had with its preset's fuel: those switched by an earlier version,
 * or whose saved settings were damaged. The mixture and the kind of injection were overwritten, so the
 * preset's; the rest is what stayed in the engine, the ECU's maps too, or the preset's if they did not.
 */
function presetFuel(s: UiState, id: string): OtherFuel | undefined {
  if (PRESETS[s.presetId]?.fuel.id !== id) return undefined;
  const preset = cloneConfig(PRESETS[s.presetId]), { fuel, diesel, ecu } = s.config;
  return id === 'diesel'
    ? { fuel: { ...preset.fuel, cetane: fuel.cetane ?? preset.fuel.cetane }, diesel, ecu: ecu?.injection ? ecu : preset.ecu }
    : { fuel: { ...preset.fuel, octane: fuel.octane }, ecu: ecu?.spark ? ecu : preset.ecu };
}

/**
 * Switch fuel. What only makes sense for one of them (its own settings, the injection, the ECU's maps
 * for it) is kept aside and comes back with it, so going there and back leaves the config as it was.
 * The first time, the other fuel starts from ordinary settings and the ECU's default maps for it.
 */
function setFuel(s: UiState, id: string) {
  const c = s.config;
  if (c.fuel.id === id) return;
  const { fuel, diesel, ecu } = c;
  const left: OtherFuel = JSON.parse(JSON.stringify({ fuel, diesel, ecu }));
  const kept = s.otherFuel?.fuel.id === id ? s.otherFuel : presetFuel(s, id);
  if (kept) {
    c.fuel = kept.fuel;
    if (kept.diesel) c.diesel = kept.diesel;
    else delete c.diesel;
  } else if (id === 'diesel') {
    c.fuel = { ...fuel, id, injection: 'direct', equivalenceRatio: 1 / 1.3, cetane: fuel.cetane ?? 52 };
    c.diesel = diesel ?? { ...DEFAULT_DIESEL_INJECTION };
  } else {
    c.fuel = { ...fuel, id, injection: 'port', equivalenceRatio: 1 };
  }
  // A diesel's own octane (25) is no petrol's.
  if (!isDiesel(s) && c.fuel.octane < PETROL_OCTANE[0]) c.fuel = { ...c.fuel, octane: FUELS[id].defaultOctane };
  if (ecu) c.ecu = ecuForFuel(c, ecu, kept?.ecu);
  s.otherFuel = left;
}

/**
 * The ECU to go back to from the engine as edited (the app's altitude not in it, as when it was switched):
 * the preset's or, running on the other fuel, that one with the default maps for this fuel.
 */
export function originalEcu(s: UiState): EcuConfig | undefined {
  const shipped = cloneConfig(PRESETS[s.presetId]).ecu;
  return shipped && !!shipped.injection !== isDiesel(s) ? ecuForFuel(s.config, shipped) : shipped;
}

/**
 * Intake cam and port, road (field absent) or racing. The fields go always in the same order: maps and
 * calibrations are found by the config's JSON, so going back to the original must give the same text.
 */
function setIntakeValve(s: UiState, change: { cam?: boolean; port?: boolean }) {
  const { cam, port, ...rest } = s.config.intakeValve;
  s.config.intakeValve = {
    ...rest,
    ...((change.cam ?? !!cam) ? { cam: 'racing' as const } : {}),
    ...((change.port ?? !!port) ? { port: 'racing' as const } : {}),
  };
}

/** Where the petrol goes in: 'airbox' is port injection far up, with all the evaporation heat taken from the air. */
function setInjection(s: UiState, v: string) {
  const { airShare: _, ...rest } = s.config.fuel;
  s.config.fuel = { ...rest, injection: v === 'airbox' ? 'port' : (v as 'vapour' | 'port' | 'direct'), ...(v === 'airbox' ? { airShare: 1 } : {}) };
}

function setFilter(s: UiState, racing: boolean) {
  const { filterDrop: _, ...rest } = s.config.intake;
  s.config.intake = { ...rest, ...(racing ? { filterDrop: RACING_FILTER_DROP } : {}) };
}

function slider(key: string, group: Group, min: number, max: number, step: number, unit: string, get: (s: UiState) => number, set: (s: UiState, v: number) => void, digits?: number): SliderDef {
  return { kind: 'slider', key, group, min, max, step, unit, get, set, digits };
}

export const PARAMS: ParamDef[] = [
  slider('rpm', 'drive', 800, 21000, 100, 'rpm', (s) => s.config.operating.rpm, (s, v) => (s.config.operating.rpm = v)),
  { ...slider('throttle', 'drive', 0, 100, 1, '%', (s) => s.config.operating.throttle * 100, (s, v) => (s.config.operating.throttle = v / 100)), textKey: (s) => (isDiesel(s) ? 'pedalDiesel' : 'throttle') },

  {
    kind: 'select', key: 'cylinderCount', group: 'block', options: ['1', '2', '3', '4', '5', '6', '8', '10', '12'], rawLabels: true,
    get: (s) => String(s.config.cylinders.count), set: (s, v) => setCylinderCount(s.config, Number(v)),
    moves: layoutMoves,
  },
  {
    kind: 'select', key: 'layout', group: 'block', options: ['inline', 'v', 'boxer'],
    get: (s) => s.config.cylinders.layout?.kind ?? 'inline',
    set: (s, v) => setLayout(s.config, v === 'inline' ? undefined : { ...layoutOf(s), kind: v as Layout['kind'] }),
    moves: layoutMoves,
    visible: (s) => canHaveBanks(s.config.cylinders.count),
  },
  {
    ...slider('bankAngle', 'block', 15, 135, 1, '°', (s) => layoutOf(s).bankAngle ?? 90, (s, v) => setLayout(s.config, { ...layoutOf(s), bankAngle: v })),
    typical: [60, 90], visible: (s) => isV(s),
  },
  {
    kind: 'select', key: 'crank', group: 'block', options: ['even', 'shared', 'cross'],
    optionsOf: (s) => (s.config.cylinders.count === 8 ? ['even', 'shared', 'cross'] : ['even', 'shared']),
    get: (s) => layoutOf(s).crank ?? 'even',
    set: (s, v) => setLayout(s.config, { ...layoutOf(s), crank: v as Layout['crank'] }),
    textKey: (s) => (s.config.cylinders.count === 8 ? 'crankV8' : 'crank'),
    optionKey: (s, o) => (s.config.cylinders.count === 8 && o === 'shared' ? 'options.flatPlane' : `options.${o}`),
    moves: layoutMoves,
    visible: (s) => isV(s),
    note: (s) => ['params.layout.intervals', { gaps: [...new Set(firingIntervals(firingOffsets(s.config)).map((g) => Math.round(g)))].sort((a, b) => a - b).join(' / ') }],
  },
  slider('bore', 'block', 50, 110, 0.5, 'mm', (s) => s.config.cylinders.bore * MM, (s, v) => (s.config.cylinders.bore = v / MM), 1),
  slider('stroke', 'block', 30, 110, 0.5, 'mm', (s) => s.config.cylinders.stroke * MM, (s, v) => (s.config.cylinders.stroke = v / MM), 1),
  slider('rodLength', 'block', 90, 220, 1, 'mm', (s) => s.config.cylinders.rodLength * MM, (s, v) => (s.config.cylinders.rodLength = v / MM)),
  slider('compressionRatio', 'block', 6, 24, 0.1, ':1', (s) => s.config.cylinders.compressionRatio, (s, v) => (s.config.cylinders.compressionRatio = v), 1),

  {
    kind: 'select', key: 'valveLayout', group: 'head', options: ['2', '3', '4', '5'],
    get: (s) => String(s.config.intakeValve.count + s.config.exhaustValve.count), set: (s, v) => setValveLayout(s.config, Number(v)),
    moves: {
      // With the bore they are in: in another, they are sized for it.
      of: (c) => ({ bore: c.cylinders.bore, valves: VALVES.map((k) => ({ count: c[k].count, diameter: c[k].diameter, maxLift: c[k].maxLift })) }),
      put: (c, { valves: [intakeValve, exhaustValve] }) => {
        // Some in a bore made smaller before do not fit: then those sized for it stay.
        if (valveFit({ cylinders: c.cylinders, intakeValve, exhaustValve }) <= VALVES_FIT) Object.assign(c, { intakeValve: { ...c.intakeValve, ...intakeValve }, exhaustValve: { ...c.exhaustValve, ...exhaustValve } });
      },
    },
  },
  slider('intakeOpen', 'head', -20, 70, 1, '°', (s) => s.config.intakeValve.open, (s, v) => (s.config.intakeValve.open = v)),
  slider('intakeClose', 'head', -40, 100, 1, '°', (s) => s.config.intakeValve.close, (s, v) => (s.config.intakeValve.close = v)),
  slider('exhaustOpen', 'head', 0, 100, 1, '°', (s) => s.config.exhaustValve.open, (s, v) => (s.config.exhaustValve.open = v)),
  slider('exhaustClose', 'head', -20, 70, 1, '°', (s) => s.config.exhaustValve.close, (s, v) => (s.config.exhaustValve.close = v)),
  slider('vvtIntake', 'head', 0, 70, 1, '°', (s) => s.config.vvt?.intake ?? 0, (s, v) => (s.config.vvt = { intake: v, exhaust: s.config.vvt?.exhaust ?? 0 })),
  slider('vvtExhaust', 'head', 0, 70, 1, '°', (s) => s.config.vvt?.exhaust ?? 0, (s, v) => (s.config.vvt = { intake: s.config.vvt?.intake ?? 0, exhaust: v })),
  slider('intakeLift', 'head', 4, 16, 0.1, 'mm', (s) => s.config.intakeValve.maxLift * MM, (s, v) => (s.config.intakeValve.maxLift = v / MM), 1),
  slider('exhaustLift', 'head', 4, 16, 0.1, 'mm', (s) => s.config.exhaustValve.maxLift * MM, (s, v) => (s.config.exhaustValve.maxLift = v / MM), 1),
  {
    kind: 'select', key: 'intakeCam', group: 'head', options: ['roadCam', 'racingCam'],
    get: (s) => (s.config.intakeValve.cam ? 'racingCam' : 'roadCam'), set: (s, v) => setIntakeValve(s, { cam: v === 'racingCam' }),
  },
  {
    kind: 'select', key: 'intakePort', group: 'head', options: ['roadPort', 'racingPort'],
    get: (s) => (s.config.intakeValve.port ? 'racingPort' : 'roadPort'), set: (s, v) => setIntakeValve(s, { port: v === 'racingPort' }),
  },
  slider('intakeDiameter', 'head', 20, 55, 0.5, 'mm', (s) => s.config.intakeValve.diameter * MM, (s, v) => (s.config.intakeValve.diameter = v / MM), 1),
  slider('exhaustDiameter', 'head', 18, 48, 0.5, 'mm', (s) => s.config.exhaustValve.diameter * MM, (s, v) => (s.config.exhaustValve.diameter = v / MM), 1),

  {
    kind: 'select', key: 'ecuEnabled', group: 'ecu', options: ['on', 'off'],
    get: (s) => (ecuOn(s) ? 'on' : 'off'),
    set: (s, v) => {
      if (v === 'on') s.config.ecu = s.config.ecu ? { ...s.config.ecu, enabled: true } : defaultEcu(s.config);
      else if (s.config.ecu) s.config.ecu = { ...s.config.ecu, enabled: false };
    },
  },
  { ...slider('lambda', 'ecu', 0.7, 2, 0.01, '', (s) => 1 / s.config.fuel.equivalenceRatio, (s, v) => (s.config.fuel.equivalenceRatio = 1 / v), 2), textKey: (s) => (isDiesel(s) ? 'lambdaDiesel' : 'lambda'), visible: manual },
  {
    kind: 'select', key: 'fuelType', group: 'fuel', options: ['gasoline', 'diesel'],
    get: (s) => s.config.fuel.id, set: setFuel,
  },
  { ...slider('cetane', 'fuel', 35, 70, 1, 'CN', (s) => s.config.fuel.cetane ?? 52, (s, v) => (s.config.fuel.cetane = v)), visible: isDiesel },
  { ...slider('injectionStart', 'ecu', -10, 30, 0.5, '°', (s) => dieselOf(s).injectionStart, (s, v) => (s.config.diesel = { ...dieselOf(s), injectionStart: v }), 1), visible: (s) => isDiesel(s) && manual(s) },
  { ...slider('railPressure', 'ecu', 300, 2500, 50, 'bar', (s) => dieselOf(s).railPressure / 1e5, (s, v) => (s.config.diesel = { ...dieselOf(s), railPressure: v * 1e5 })), visible: isDiesel },
  {
    kind: 'select', key: 'injection', group: 'fuel', visible: petrolOnly, options: ['vapour', 'port', 'airbox', 'direct'],
    get: (s) => (s.config.fuel.injection === 'port' && s.config.fuel.airShare !== undefined ? 'airbox' : s.config.fuel.injection ?? 'vapour'), set: setInjection,
  },
  // A diesel's own octane (25) is no petrol's: seen from one, as the original of an engine switched to petrol, the usual.
  { ...slider('octane', 'fuel', ...PETROL_OCTANE, 1, 'RON', (s) => (isDiesel(s) ? FUELS.gasoline.defaultOctane : s.config.fuel.octane), (s, v) => (s.config.fuel.octane = v)), visible: petrolOnly },
  { ...slider('sparkAdvance', 'ecu', -15, 50, 0.5, '°', (s) => s.config.combustion.sparkAdvance, (s, v) => (s.config.combustion.sparkAdvance = v), 1), visible: (s) => petrolOnly(s) && manual(s) },
  { ...slider('burnDuration', 'model', 25, 90, 1, '°', (s) => s.config.combustion.burnDuration, (s, v) => (s.config.combustion.burnDuration = v)), visible: petrolOnly },
  slider('combustionEfficiency', 'model', 85, 100, 0.5, '%', (s) => s.config.combustion.efficiency * 100, (s, v) => (s.config.combustion.efficiency = v / 100), 1),
  {
    kind: 'select', key: 'combustionModel', visible: petrolOnly, group: 'model', options: ['wiebe', 'instant'],
    get: (s) => s.config.combustion.model, set: (s, v) => (s.config.combustion.model = v as 'wiebe' | 'instant'),
  },

  {
    kind: 'select', key: 'airFilter', group: 'breathing', options: ['roadFilter', 'racingFilter'],
    get: (s) => (s.config.intake.filterDrop === undefined ? 'roadFilter' : 'racingFilter'), set: (s, v) => setFilter(s, v === 'racingFilter'),
  },
  slider('intakeRunnerLength', 'breathing', 0, 800, 10, 'mm', (s) => (s.config.intake.runnerLength ?? 0) * MM, (s, v) => (s.config.intake.runnerLength = v / MM)),
  slider('intakeRunnerDiameter', 'breathing', 20, 70, 1, 'mm', (s) => (s.config.intake.runnerDiameter ?? 0.04) * MM, (s, v) => (s.config.intake.runnerDiameter = v / MM)),
  slider('exhaustRunnerLength', 'breathing', 0, 1200, 10, 'mm', (s) => (s.config.exhaust.runnerLength ?? 0) * MM, (s, v) => (s.config.exhaust.runnerLength = v / MM)),
  slider('exhaustRunnerDiameter', 'breathing', 20, 70, 1, 'mm', (s) => (s.config.exhaust.runnerDiameter ?? 0.035) * MM, (s, v) => (s.config.exhaust.runnerDiameter = v / MM)),
  slider('plenumVolume', 'breathing', 0.5, 20, 0.1, 'L', (s) => s.config.intake.plenumVolume * 1000, (s, v) => (s.config.intake.plenumVolume = v / 1000), 1),
  slider('throttleDiameter', 'breathing', 20, 200, 1, 'mm', (s) => s.config.intake.throttleDiameter * MM, (s, v) => (s.config.intake.throttleDiameter = v / MM)),
  slider('exhaustVolume', 'breathing', 0.5, 10, 0.1, 'L', (s) => s.config.exhaust.plenumVolume * 1000, (s, v) => (s.config.exhaust.plenumVolume = v / 1000), 1),
  slider('tailpipeDiameter', 'breathing', 15, 150, 1, 'mm', (s) => s.config.exhaust.tailpipeDiameter * MM, (s, v) => (s.config.exhaust.tailpipeDiameter = v / MM)),

  {
    kind: 'select', key: 'turbo', group: 'turbo', options: ['yes', 'no'],
    get: (s) => (s.config.turbo?.enabled ? 'yes' : 'no'), set: (s, v) => setTurbo(s, { enabled: v === 'yes' }),
  },
  { ...slider('boost', 'turbo', 0, 2.5, 0.05, 'bar', (s) => turboOf(s).boost / 1e5, (s, v) => setTurbo(s, { boost: v * 1e5 }), 2), visible: (s) => !(ecuOn(s) && s.config.ecu?.boost) },
  slider('turbineDiameter', 'turbo', 10, 60, 0.5, 'mm', (s) => turboOf(s).turbineDiameter * MM, (s, v) => setTurbo(s, { turbineDiameter: v / MM }), 1),
  slider('compressorDiameter', 'turbo', 20, 100, 1, 'mm', (s) => turboOf(s).compressorDiameter * MM, (s, v) => setTurbo(s, { compressorDiameter: v / MM })),
  {
    kind: 'select', key: 'variableGeometry', group: 'turbo', options: ['yes', 'no'],
    get: (s) => (turboOf(s).variableGeometry ? 'yes' : 'no'), set: (s, v) => setTurbo(s, { variableGeometry: v === 'yes' }),
  },
  {
    kind: 'select', key: 'compressorType', group: 'turbo', options: [...COMPRESSOR_FAMILIES],
    get: (s) => familyOf(s), set: (s, v) => setTurbo(s, { compressor: v as CompressorFamily, compressorTrim: COMPRESSOR_DATA[v as CompressorFamily].trim }),
    moves: { of: (c) => ({ compressorTrim: c.turbo?.compressorTrim }), put: (c, { compressorTrim }) => Object.assign(c.turbo!, { compressorTrim }) },
  },
  {
    ...slider('compressorTrim', 'turbo', 40, 80, 1, '', (s) => turboOf(s).compressorTrim ?? COMPRESSOR_DATA[familyOf(s)].trim, (s, v) => setTurbo(s, { compressorTrim: v })),
    typical: [45, 70],
  },
  {
    kind: 'select', key: 'compressorCustom', group: 'turbo', options: ['no', 'yes'],
    get: (s) => (hasCustom(s) ? 'yes' : 'no'), set: (s, v) => setTurbo(s, { compressorCustom: v === 'yes' ? (turboOf(s).compressorCustom ?? {}) : undefined }),
  },
  customSlider('compressorSlip', 'slip', 0.7, 1.2, 0.005, '', 3),
  customSlider('compressorBacksweep', 'backsweep', 0, 6, 0.1, '', 1),
  customSlider('compressorPeakEfficiency', 'efficiency', 0.6, 0.85, 0.01, '', 2),
  customSlider('compressorBestFlow', 'bestFlow', 0.04, 0.2, 0.005, '', 3),
  customSlider('compressorChokeFlow', 'chokeFlow', 0.06, 0.26, 0.005, '', 3),
  {
    ...slider('compressorSurgeFlow', 'turbo', 0.5, 2, 0.05, '×', (s) => turboOf(s).compressorCustom?.surgeFlow ?? 1, (s, v) => setTurbo(s, { compressorCustom: { ...turboOf(s).compressorCustom, surgeFlow: v } }), 2),
    visible: hasCustom,
  },
  customSlider('compressorMaxTip', 'maxTip', 400, 650, 5, 'm/s', 0),
  customSlider('compressorBearing', 'bearing', 0.3, 1.5, 0.05, '×', 2),
  {
    ...slider('restrictor', 'turbo', 0, 60, 0.5, 'mm', (s) => (turboOf(s).restrictor ?? 0) * MM, (s, v) => setTurbo(s, { restrictor: v > 0 ? v / MM : undefined }), 1),
  },
  {
    kind: 'select', key: 'intercooler', group: 'turbo', options: ['yes', 'no'],
    get: (s) => (turboOf(s).intercooler ? 'yes' : 'no'), set: (s, v) => setTurbo(s, { intercooler: v === 'yes' }),
  },
  {
    kind: 'select', key: 'catalyst', textKey: (s) => (isDiesel(s) ? 'catalystDiesel' : 'catalyst'), group: 'aftertreatment', options: ['yes', 'no'],
    get: (s) => (atOf(s).catalyst ? 'yes' : 'no'), set: (s, v) => (s.config.aftertreatment = { ...atOf(s), catalyst: v === 'yes' }),
  },
  {
    kind: 'select', key: 'filter', textKey: (s) => (isDiesel(s) ? 'filterDiesel' : 'filter'), group: 'aftertreatment', options: ['yes', 'no'],
    get: (s) => (atOf(s).filter ? 'yes' : 'no'), set: (s, v) => (s.config.aftertreatment = { ...atOf(s), filter: v === 'yes' }),
  },
  {
    kind: 'select', key: 'scr', visible: isDiesel, group: 'aftertreatment', options: ['yes', 'no'],
    get: (s) => (atOf(s).scr ? 'yes' : 'no'), set: (s, v) => (s.config.aftertreatment = { ...atOf(s), scr: v === 'yes' }),
  },
  slider('sootLoad', 'aftertreatment', 0, 8, 0.1, 'g/L', (s) => atOf(s).sootLoad, (s, v) => (s.config.aftertreatment = { ...atOf(s), sootLoad: v }), 1),
  {
    ...slider('egrOpening', 'egr', 0, 100, 1, '%', (s) => (s.config.egr?.opening ?? 0) * 100, (s, v) => (s.config.egr = { ...egrOf(s), opening: v / 100 })),
    // With an EGR map the ECU's loop moves the valve to hold its rate target, whatever the opening.
    ecuControlled: (s) => ecuOn(s) && !!s.config.ecu?.egr && (s.config.egr?.opening ?? 0) > 0,
  },
  slider('egrDiameter', 'egr', 6, 30, 0.5, 'mm', (s) => egrOf(s).diameter * MM, (s, v) => (s.config.egr = { ...egrOf(s), diameter: v / MM }), 1),
  {
    kind: 'select', key: 'egrCooled', group: 'egr', options: ['cooled', 'hot'],
    get: (s) => (egrOf(s).cooled ? 'cooled' : 'hot'), set: (s, v) => (s.config.egr = { ...egrOf(s), cooled: v === 'cooled' }),
  },
  { ...slider('knockMultiplier', 'model', 0.5, 3, 0.05, '×', (s) => s.config.knock?.delayMultiplier ?? 1, (s, v) => (s.config.knock = { delayMultiplier: v }), 2), visible: petrolOnly },

  {
    kind: 'select', key: 'heatModel', group: 'model', options: ['woschni', 'adiabatic'],
    get: (s) => s.config.heatTransfer.model, set: (s, v) => (s.config.heatTransfer.model = v as 'woschni' | 'adiabatic'),
  },
  {
    kind: 'select', key: 'wallMode', group: 'model', options: ['balance', 'fixed'], visible: hasWallHeat,
    get: (s) => (s.config.heatTransfer.conductance ? 'balance' : 'fixed'),
    set: (s, v) => (s.config.heatTransfer = { ...s.config.heatTransfer, conductance: v === 'balance' ? WALL_DATA.conductance : 0 }),
    moves: { of: (c) => ({ conductance: c.heatTransfer.conductance }), put: (c, { conductance }) => { c.heatTransfer.conductance = conductance; } },
  },
  { ...slider('wallConductance', 'model', 1.5, 8, 0.1, 'kW/m²K', (s) => (s.config.heatTransfer.conductance || WALL_DATA.conductance) / 1000, (s, v) => (s.config.heatTransfer.conductance = v * 1000), 1), visible: (s) => hasWallHeat(s) && !!s.config.heatTransfer.conductance },
  { ...slider('wallTemperature', 'model', 330, 650, 5, 'K', (s) => s.config.heatTransfer.wallTemperature, (s, v) => (s.config.heatTransfer.wallTemperature = v)), visible: (s) => hasWallHeat(s) && !s.config.heatTransfer.conductance },
  slider('heatMultiplier', 'model', 0, 2, 0.05, '×', (s) => s.config.heatTransfer.multiplier, (s, v) => (s.config.heatTransfer.multiplier = v), 2),
  slider('frictionScale', 'model', 0, 2, 0.05, '×', (s) => s.extras.frictionScale, (s, v) => (s.extras.frictionScale = v), 2),

  slider('altitude', 'ambient', 0, 4000, 50, 'm', (s) => s.extras.altitude, (s, v) => (s.extras.altitude = v)),
  slider('ambientTemperature', 'ambient', -20, 45, 1, '°C', (s) => s.config.ambient.temperature - 273.15, (s, v) => (s.config.ambient.temperature = v + 273.15)),
];

const withFormat = (key: string, format: (v: number) => string) => {
  const p = PARAMS.find((d) => d.key === key);
  if (p && p.kind === 'slider') p.format = format;
};
withFormat('wallTemperature', (v) => tempBoth(v));
withFormat('ambientTemperature', (v) => tempBoth(v + 273.15));
withFormat('restrictor', (v) => (v > 0 ? `${num(v, 1)} mm` : i18n.t('params.restrictor.none')));

export const GROUPS: Group[] = ['drive', 'ecu', 'block', 'head', 'breathing', 'turbo', 'aftertreatment', 'egr', 'fuel', 'ambient', 'model'];

const tune = (key: string, extra: Partial<SliderDef>) => {
  const p = PARAMS.find((d) => d.key === key);
  if (p && p.kind === 'slider') Object.assign(p, extra);
};
for (const p of PARAMS) if (p.group === 'model') p.level = 'advanced';
tune('compressionRatio', { typicalOf: (s) => (isDiesel(s) ? [15, 18] : [9, 12.5]) });
tune('lambda', { typicalOf: (s) => (isDiesel(s) ? [1.2, 1.5] : [0.85, 1.05]) });
tune('cetane', { typical: [46, 56] });
tune('injectionStart', { typical: [-2, 20] });
tune('railPressure', { typical: [1200, 2200] });
tune('sparkAdvance', { typical: [-5, 40] });
tune('octane', { typical: [91, 100] });
tune('sootLoad', { typical: [0, 3] });
tune('boost', { typical: [0.5, 1.6] });
tune('intakeOpen', { typical: [0, 40] });
tune('intakeClose', { typical: [30, 70] });
tune('exhaustOpen', { typical: [30, 70] });
tune('exhaustClose', { typical: [0, 40] });
tune('rodLength', { typical: [120, 160] });

/** Valve events are written out ("10° before TDC") instead of BTDC/ABDC abbreviations. */
export const VALVE_EVENT_KEYS: Record<string, 'beforeTdc' | 'afterBdc' | 'beforeBdc' | 'afterTdc'> = {
  intakeOpen: 'beforeTdc', intakeClose: 'afterBdc', exhaustOpen: 'beforeBdc', exhaustClose: 'afterTdc',
};

/**
 * Valves per cylinder (intake + exhaust) and typical head diameters as a fraction
 * of the bore for each layout, so a new layout starts from a buildable head.
 */
const VALVE_LAYOUTS: Record<number, { intake: number; exhaust: number; di: number; de: number }> = {
  2: { intake: 1, exhaust: 1, di: 0.46, de: 0.39 },
  3: { intake: 2, exhaust: 1, di: 0.35, de: 0.42 },
  4: { intake: 2, exhaust: 2, di: 0.39, de: 0.33 },
  5: { intake: 3, exhaust: 2, di: 0.3, de: 0.33 },
};

function setValveLayout(c: EngineConfig, total: number) {
  const l = VALVE_LAYOUTS[total];
  if (!l) return;
  const B = c.cylinders.bore;
  c.intakeValve.count = l.intake;
  c.exhaustValve.count = l.exhaust;
  c.intakeValve.diameter = Math.round(l.di * B * 2000) / 2000;
  c.exhaustValve.diameter = Math.round(l.de * B * 2000) / 2000;
  // Lift around a quarter of the diameter, where the port starts to limit the flow.
  c.intakeValve.maxLift = Math.round(0.28 * c.intakeValve.diameter * 10000) / 10000;
  c.exhaustValve.maxLift = Math.round(0.3 * c.exhaustValve.diameter * 10000) / 10000;
}

/** Standard-atmosphere pressure at an altitude, Pa. */
export function pressureAtAltitude(h: number): number {
  return 101325 * Math.pow(1 - 2.25577e-5 * h, 5.25588);
}

/** The config the simulator actually receives (extras applied). */
export function effectiveConfig(s: UiState): EngineConfig {
  const c: EngineConfig = JSON.parse(JSON.stringify(s.config));
  const f = s.extras.frictionScale;
  c.friction = { a: c.friction.a * f, b: c.friction.b * f, c: c.friction.c * f, d: c.friction.d * f };
  c.ambient.pressure = pressureAtAltitude(s.extras.altitude);
  return c;
}
