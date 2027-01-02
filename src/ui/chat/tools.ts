import type { TFunction } from 'i18next';
import { compressorOf, displacedVolume, EngineConfig } from '../../core/config';
import { diagnoseGeometry, diagnoseRange, knockAtEdge, RangeFinding, unseen } from '../../core/diagnostics';
import { DESIGN_USES, DesignUse, designAndCheck, designTemplate } from '../../core/design';
import { FUELS } from '../../core/thermo/fuels';
import { Points, problemsLeft, repair, replay } from '../../core/repair';
import { CycleResult } from '../../core/simulator';
import { CalibrationGoal, calibrationGoals, CellOutcome, isDieselConfig, limitsFor } from '../../core/calibrate';
import { defaultEcu, EcuConfig, type EcuMapId, inMapRange, Map1D, Map2D } from '../../core/ecu';
import { mapKey } from '../../core/engineMap';
import { loadCalibration, ShippedCalibration } from '../calibrationCache';
import { PRESETS } from '../../core/engines/presets';
import { designed, setParam } from '../edits';
import { figures } from '../format';
import { effectiveConfig, type ParamDef, PARAMS, UiState } from '../params';

/**
 * The tools the chat assistant can use on the app: the same things the user can do, the
 * simulator behind every number. Described once, in JSON Schema, for both providers.
 */
export interface ToolSpec {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
}

/** What the tools need from the app. */
export interface ChatContext {
  ui: () => UiState;
  setUi: (f: (s: UiState) => UiState) => void;
  /** Another engine in the place of the one loaded. */
  place: (engine: UiState) => void;
  /** Full-pedal points over each engine's diagnosis speeds (worker pool). */
  evaluate: (configs: EngineConfig[]) => Promise<Points[]>;
  /** One operating point. */
  point: (config: EngineConfig, rpm: number, throttle: number) => Promise<CycleResult>;
  t: TFunction;
  /** Engines designed in this conversation, by id, to load on request. */
  designs: Map<string, { config: EngineConfig; template: string }>;
  /** The engine the model is working on (`engineKey`), as the last tool to tell it of one left it. Until one does, the one it starts with, if given. */
  known?: string;
}

/** ECU maps the chat can read and change, with the factor from stored to shown units and the row axis. */
const ECU_MAPS = ['spark', 'lambda', 'enrich', 'boost', 'injection', 'smoke', 'egr', 'camIntake', 'camExhaust'] as const satisfies readonly EcuMapId[];
const MAP_UNITS: Record<EcuMapId, { unit: string; factor: number; rows?: 'charge' | 'pedal' }> = {
  spark: { unit: 'deg BTDC', factor: 1, rows: 'charge' },
  lambda: { unit: 'lambda', factor: 1, rows: 'charge' },
  enrich: { unit: 'lambda at full pedal', factor: 1 },
  boost: { unit: 'bar gauge at full pedal (the pedal scales it; on a diesel, what goes over the turbo boost of the engine only comes in from 85 to 95 % pedal)', factor: 1e-5 },
  injection: { unit: 'deg BTDC, start of injection', factor: 1, rows: 'pedal' },
  smoke: { unit: 'richest lambda the smoke limiter allows', factor: 1 },
  egr: { unit: '% of the charge (rate target)', factor: 100, rows: 'pedal' },
  camIntake: { unit: 'deg crank, intake advance', factor: 1, rows: 'pedal' },
  camExhaust: { unit: 'deg crank, exhaust retard', factor: 1, rows: 'pedal' },
};
const grid = (m: Map1D | Map2D): number[][] => ('y' in m ? m.z : [m.z]);

/** The tools that change the loaded engine. */
export const CHANGES_ENGINE = new Set(['set_parameters', 'set_ecu', 'set_ecu_map', 'apply_calibration', 'apply_fixes', 'use_design']);

export const TOOLS: ToolSpec[] = [
  {
    name: 'get_engine',
    description: 'The engine loaded in the app now: geometry, valves, fuel, turbo, ECU, and the preset it comes from. Call this first to know what the user is looking at.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_parameters',
    description: 'The parameters the user can set in the sidebar, with their key, unit, range or options and current value. Use the keys with set_parameters.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_parameters',
    description: 'Change sidebar parameters of the loaded engine (the user sees the change at once and can undo it with Reset). Values are clamped to each parameter\'s range. Only do this when the user asked for the change or agreed to it.',
    input_schema: {
      type: 'object',
      properties: {
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: { key: { type: 'string' }, value: { type: ['number', 'string'] } },
            required: ['key', 'value'],
            additionalProperties: false,
          },
        },
      },
      required: ['changes'],
      additionalProperties: false,
    },
  },
  {
    name: 'simulate',
    description: 'Simulate the loaded engine at one operating point (engine speed and pedal/throttle 0-1) with the full model: torque, power, fuel per kWh, boost, peak pressure, exhaust temperature, knock and the diagnosis of that point.',
    input_schema: {
      type: 'object',
      properties: { rpm: { type: 'number' }, throttle: { type: 'number', description: '0 to 1; 1 is full pedal' } },
      required: ['rpm', 'throttle'],
      additionalProperties: false,
    },
  },
  {
    name: 'diagnose',
    description: 'Diagnose the loaded engine at full pedal across its speed range: problems that would stop or break it and notes, where they show, and torque/power at each speed. Takes some seconds.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'find_fixes',
    description: 'Run the repair assistant on the loaded engine: it simulates the changes a tuner would try for each problem and keeps, step by step, the one that leaves the engine best. Returns the steps (remedy ids with what they change and the effect); nothing is applied. Takes from seconds to a few minutes.',
    input_schema: {
      type: 'object',
      properties: { serious_only: { type: 'boolean', description: 'Only fix what would stop or break the engine, leave the notes (default false)' } },
      additionalProperties: false,
    },
  },
  {
    name: 'apply_fixes',
    description: 'Apply remedies (ids from find_fixes, in order) to the loaded engine. Only when the user agreed.',
    input_schema: {
      type: 'object',
      properties: { remedies: { type: 'array', items: { type: 'string' } } },
      required: ['remedies'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_ecu',
    description: 'The ECU of the loaded engine: whether it is on, rev limit, knock control, and its maps (axes and values in the units given), plus the calibration goals offered for this engine and whether one comes precalculated. With the ECU on, the maps set spark, mixture, boost, injection timing, smoke limit, EGR and cams, and the sidebar sliders for those hide or lock: this is where a tuner works.',
    input_schema: {
      type: 'object',
      properties: { maps: { type: 'array', items: { type: 'string', enum: [...ECU_MAPS] }, description: 'Only these maps (default: all)' } },
      additionalProperties: false,
    },
  },
  {
    name: 'set_ecu',
    description: 'Switch the ECU on or off, set its rev limit or knock control. Switching it on the first time gives it default maps. Only when the user asked for it or agreed.',
    input_schema: {
      type: 'object',
      properties: { enabled: { type: 'boolean' }, rev_limit_rpm: { type: 'number' }, knock_control: { type: 'boolean' } },
      additionalProperties: false,
    },
  },
  {
    name: 'set_ecu_map',
    description: 'Change one ECU map of the loaded engine, in the units get_ecu gives (boost: bar gauge; egr: % of the charge). Either give the whole grid (values: rows × rpm, same shape as get_ecu; a 1-D map is one row), or scale and/or add to the cells within an rpm range and a row range (row: charge or pedal 0-1, per map). The user can undo it in the ECU tab. Only when the user asked for it or agreed.',
    input_schema: {
      type: 'object',
      properties: {
        map: { type: 'string', enum: [...ECU_MAPS] },
        values: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
        scale: { type: 'number', description: 'Multiply the selected cells by this' },
        add: { type: 'number', description: 'Then add this to them (map units)' },
        rpm_from: { type: 'number' }, rpm_to: { type: 'number' },
        row_from: { type: 'number' }, row_to: { type: 'number' },
      },
      required: ['map'],
      additionalProperties: false,
    },
  },
  {
    name: 'apply_calibration',
    description: 'Load a precalculated ECU calibration for the loaded engine (presets with their own hardware have them, whatever their maps; get_ecu says which). It switches the ECU on. Goals: power (most torque within the maker\'s margins), stage1 (a remap on the same hardware: up to just short of the damage limits), economy (petrol only: least fuel at part load). Replaces the ECU maps; returns full-pedal torque and power before and after, the boost by rpm and the limits it kept to; what is marked "unsettled" (full-pedal cells, boosts, and part-pedal cells by rpm and pedal) did not settle in the simulation, so their figures are only those of the last cycle. For an engine without one, the user can run the automatic calibration in the ECU tab (it takes minutes); you cannot start it. Only when the user asked for it or agreed.',
    input_schema: {
      type: 'object',
      properties: { goal: { type: 'string', enum: ['power', 'stage1', 'economy'] } },
      required: ['goal'],
      additionalProperties: false,
    },
  },
  {
    name: 'design_engine',
    description: `Design an engine from scratch for a use and a power: sizes it with design rules, checks it on the simulator, resizes it if the power is off and fixes what would stop or break it. Returns the decisions with their reasons, the result ("left": the problems and notes it still has, with their severity; "unsettled_rpm": speeds where a diesel did not settle, so its figures there are only those of the last cycle) and a design_id; it is not loaded until use_design. Uses: ${DESIGN_USES.join(', ')}.`,
    input_schema: {
      type: 'object',
      properties: {
        use: { type: 'string', enum: DESIGN_USES },
        power_kw: { type: 'number' },
        cylinders: { type: 'integer', description: 'Optional; default: what suits the use' },
      },
      required: ['use', 'power_kw'],
      additionalProperties: false,
    },
  },
  {
    name: 'use_design',
    description: 'Load a design from design_engine into the app (replaces the loaded engine; the user can go back by choosing a preset). Only when the user agreed.',
    input_schema: { type: 'object', properties: { design_id: { type: 'string' } }, required: ['design_id'], additionalProperties: false },
  },
];

/**
 * The precalculated calibration for this engine: as it is, or with the preset's own ECU (a
 * calibration replaces every map, so maps changed or the ECU switched off do not matter as
 * long as the hardware is the preset's).
 */
async function findCalibration(config: EngineConfig, presetId: string, goal: CalibrationGoal) {
  const stock = PRESETS[presetId]?.ecu;
  const keys = [config.ecu?.enabled ? mapKey(config) : null, stock?.enabled ? mapKey({ ...config, ecu: stock }) : null];
  for (const key of new Set(keys)) {
    const c = key ? await loadCalibration(key, goal) : null;
    if (c) return c;
  }
  return null;
}

/** Goals offered for the engine and whether each comes precalculated with the site. */
async function shippedGoals(config: EngineConfig, presetId: string) {
  return Promise.all(calibrationGoals(config).map(async (goal) => ({ goal, precalculated: !!(await findCalibration(config, presetId, goal)) })));
}

const r1 = (v: number, d = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

/** What a calibration gives, for the chat. What does not settle says nothing of the limits: its figures are those of the last cycle. */
export function calibrationFigures({ cells, boosts }: Pick<ShippedCalibration, 'cells' | 'boosts'>) {
  const kw = (torque: number, rpm: number) => r1((torque * rpm * Math.PI) / 30 / 1000);
  const flags = (x: { before: CellOutcome; after: CellOutcome }) => ({ ...(x.before.unsettled ? { unsettled_before: true } : {}), ...(x.after.unsettled ? { unsettled_after: true } : {}) });
  const partPedal = (k: 'before' | 'after') => cells.filter((x) => x.pedal < 0.999 && x[k].unsettled).map((x) => `${x.rpm} rpm, ${r1(100 * x.pedal)} %`);
  const before = partPedal('before'), after = partPedal('after');
  return {
    full_pedal: cells.filter((x) => x.pedal >= 0.999).map((x) => ({
      rpm: x.rpm,
      torque_before_nm: r1(x.before.torque), torque_after_nm: r1(x.after.torque),
      power_before_kw: kw(x.before.torque, x.rpm), power_after_kw: kw(x.after.torque, x.rpm),
      ...(x.after.unsettled ? {} : { within_limits_after: x.after.ok }), ...flags(x),
    })),
    boost_bar: boosts.map((b) => ({ rpm: b.rpm, bar: r1(b.boost / 1e5, 2), ...flags(b) })),
    cells_out_of_limits_after: cells.filter((x) => !x.after.ok && !x.after.unsettled).length,
    ...(before.length ? { part_pedal_unsettled_before: before } : {}),
    ...(after.length ? { part_pedal_unsettled_after: after } : {}),
  };
}

function engineSummary(e: EngineConfig, presetId: string) {
  const c = e.cylinders;
  return {
    preset: presetId,
    fuel: e.fuel.id,
    diesel: !!FUELS[e.fuel.id]?.compressionIgnition,
    octane: e.fuel.octane,
    cylinders: c.count,
    layout: c.layout ?? { kind: 'inline' },
    bore_mm: r1(c.bore * 1000), stroke_mm: r1(c.stroke * 1000), rod_mm: r1(c.rodLength * 1000),
    displacement_l: r1(displacedVolume(e) * c.count * 1000, 3),
    compression_ratio: c.compressionRatio,
    intake_valves: { count: e.intakeValve.count, diameter_mm: r1(e.intakeValve.diameter * 1000), lift_mm: r1(e.intakeValve.maxLift * 1000), opens_btdc: e.intakeValve.open, closes_abdc: e.intakeValve.close },
    exhaust_valves: { count: e.exhaustValve.count, diameter_mm: r1(e.exhaustValve.diameter * 1000), lift_mm: r1(e.exhaustValve.maxLift * 1000), opens_bbdc: e.exhaustValve.open, closes_atdc: e.exhaustValve.close },
    intake: { runner_mm: r1((e.intake.runnerLength ?? 0) * 1000), throttle_mm: r1(e.intake.throttleDiameter * 1000) },
    exhaust: { runner_mm: r1((e.exhaust.runnerLength ?? 0) * 1000) },
    turbo: e.turbo?.enabled ? { boost_bar: r1(e.turbo.boost / 1e5, 2), compressor_mm: r1(e.turbo.compressorDiameter * 1000), turbine_mm: r1(e.turbo.turbineDiameter * 1000), intercooler: e.turbo.intercooler, variable_geometry: !!e.turbo.variableGeometry, ...(e.turbo.compressorCustom ? { compressor_custom: e.turbo.compressorCustom } : {}) } : null,
    ecu: e.ecu?.enabled ? { rev_limit_rpm: e.ecu.revLimit, knock_control: e.ecu.knockControl, maps: Object.keys(e.ecu).filter((k) => typeof (e.ecu as unknown as Record<string, unknown>)[k] === 'object') } : null,
    operating_point: { rpm: e.operating.rpm, throttle: e.operating.throttle },
    altitude_m: undefined as number | undefined,
  };
}

function pointSummary(e: EngineConfig, r: CycleResult) {
  return {
    torque_nm: r1(r.torque), power_kw: r1(r.power / 1000), bmep_bar: r1(r.bmep / 1e5),
    fuel_g_per_kwh: r1(r.bsfc, 0), brake_efficiency_pct: r1(r.brakeEfficiency * 100),
    volumetric_efficiency: r1(r.volumetricEfficiency, 3), peak_pressure_bar: r1(r.pMax / 1e5, 0),
    exhaust_c: r1(r.meanExhaustTemperature - 273.15, 0), knock: r.knock.occurs, knock_only_at_limit: knockAtEdge(e, r), knock_retard_deg: r.ecu?.knockRetard ?? null,
    boost_bar: r.turbo ? r1(r.turbo.boost / 1e5, 2) : null, lambda: r1(r.emissions.lambda, 2), converged: r.converged,
  };
}

/** A finding as the interface writes it. */
const findingText = (t: TFunction, f: RangeFinding): string => t(`diag.items.${f.id}`, { defaultValue: f.id, ...figures(f.values) });

const fail = (message: string) => JSON.stringify({ error: message });

/** The engine a tool works on. What it waits for may come when the user has changed it or loaded another: then it is no longer `loaded`. */
function engineAt(ctx: ChatContext) {
  const ui = ctx.ui(), key = engineKey(ui);
  return { ui, config: effectiveConfig(ui), loaded: () => engineKey(ctx.ui()) === key };
}
/** Tells an engine from another, or from itself changed; not by the point it runs at. */
export const engineKey = (ui: UiState): string => `${ui.presetId} ${mapKey(effectiveConfig(ui))}`;
const REPLACED = fail('the user has changed the engine, or loaded another, since you last looked at it: look at it again (get_engine) before going on');

/**
 * Runs one tool; the result is JSON text for the model. One that changes the engine does nothing, once,
 * if it is no longer the one the model knows: what it asks for was meant for that one.
 */
export async function runTool(name: string, input: Record<string, unknown>, ctx: ChatContext): Promise<string> {
  const stranger = CHANGES_ENGINE.has(name) && ctx.known !== undefined && ctx.known !== engineKey(ctx.ui());
  const result = stranger ? REPLACED : await run(name, input, ctx);
  // A design says nothing of the engine loaded, nor does an error but that one.
  if (result === REPLACED || (name !== 'design_engine' && !result.startsWith('{"error"'))) ctx.known = engineKey(ctx.ui());
  return result;
}

async function run(name: string, input: Record<string, unknown>, ctx: ChatContext): Promise<string> {
  const { ui, config, loaded } = engineAt(ctx);
  switch (name) {
    case 'get_engine': {
      const s = engineSummary(ui.config, ui.presetId);
      s.altitude_m = ui.extras.altitude;
      return JSON.stringify(s);
    }
    case 'list_parameters':
      return JSON.stringify(PARAMS.filter((p) => !p.visible || p.visible(ui)).map((p) => ({
        key: p.key,
        label: ctx.t(`params.${p.textKey?.(ui) ?? p.key}.label`, { defaultValue: p.key }),
        ...(p.kind === 'slider'
          ? { unit: p.unit, min: p.min, max: p.max, value: r1(p.get(ui), 4), ...(p.ecuControlled?.(ui) ? { set_by_ecu: true } : {}) }
          : { options: p.optionsOf?.(ui) ?? p.options, value: p.get(ui) }),
      })));
    case 'set_parameters': {
      const changes = input.changes;
      if (!Array.isArray(changes)) return fail('changes must be a list of {key, value}');
      const done: unknown[] = [], errors: string[] = [], set = new Set<ParamDef>();
      ctx.setUi((s) => {
        const n: UiState = JSON.parse(JSON.stringify(s));
        for (const ch of changes as { key?: unknown; value?: unknown }[]) {
          const p = PARAMS.find((x) => x.key === ch.key);
          if (!p) { errors.push(`unknown parameter ${String(ch.key)}`); continue; }
          if (p.kind === 'slider' && p.ecuControlled?.(n)) { errors.push(`${p.key}: set by the ECU while it is on (change its map, or switch the ECU off)`); continue; }
          if (p.kind === 'slider') {
            const v = Number(ch.value);
            if (!Number.isFinite(v)) { errors.push(`${p.key}: not a number`); continue; }
            setParam(n, p, Math.min(p.max, Math.max(p.min, v)));
          } else {
            const options = p.optionsOf?.(n) ?? p.options;
            const v = String(ch.value);
            if (!options.includes(v)) { errors.push(`${p.key}: one of ${options.join(', ')}`); continue; }
            setParam(n, p, v);
          }
          set.add(p);
        }
        // As they end up: one change can move what another set, or not take at all.
        for (const p of set) done.push({ key: p.key, value: p.kind === 'slider' ? r1(p.get(n), 4) : p.get(n) });
        return n;
      });
      return JSON.stringify({ applied: done, errors });
    }
    case 'simulate': {
      const rpm = Number(input.rpm), throttle = Number(input.throttle);
      if (!Number.isFinite(rpm) || rpm < 300 || rpm > 25000) return fail('rpm between 300 and 25000');
      if (!Number.isFinite(throttle) || throttle < 0 || throttle > 1) return fail('throttle between 0 and 1');
      const r = await ctx.point(config, rpm, throttle);
      if (!loaded()) return REPLACED;
      return JSON.stringify({ rpm, throttle, ...pointSummary(config, r), diagnosis: diagnoseRange(config, [{ rpm, result: r }]).map((f) => ({ id: f.id, severity: f.severity, values: f.values, text: findingText(ctx.t, f) })) });
    }
    case 'diagnose': {
      const [points] = await ctx.evaluate([config]);
      if (!loaded()) return REPLACED;
      const findings = diagnoseRange(config, points);
      return JSON.stringify({
        geometry: unseen(diagnoseGeometry(config), findings).map((d) => ({ id: d.id, severity: d.severity, values: d.values, ...(d.inMap ? { only_in_some_cells_of_the_ecu_maps: true } : {}) })),
        findings: findings.map((f) => ({ id: f.id, severity: f.severity, worst_rpm: r1(f.worstRpm, 0), rpms: f.rpms.map((x) => r1(x, 0)), values: f.values, caused_by: f.causedBy, text: findingText(ctx.t, f) })),
        full_pedal: points.map((p) => ({ rpm: r1(p.rpm, 0), ...pointSummary(config, p.result) })),
      });
    }
    case 'find_fixes': {
      const seriousOnly = input.serious_only === true;
      const out = await repair(config, ctx.evaluate, () => {}, 6, undefined, seriousOnly);
      if (!loaded()) return REPLACED;
      const state = (a: typeof out.final) => ({ problems: [...a.geometry.filter((d) => d.severity !== 'info').map((d) => `${d.id} (${d.severity})`), ...a.findings.filter((f) => f.severity !== 'info').map((f) => `${f.id} (${f.severity}) at ${f.rpms.length} speeds`)], peak_power_kw: r1(a.peakPower / 1000), peak_torque_nm: r1(a.peakTorque) });
      return JSON.stringify({
        steps: out.steps.map((s) => ({ remedy: s.remedy, change: ctx.t(`repair.remedy.${s.remedy}.name`, Object.fromEntries(Object.entries(s.values).map(([k, v]) => [k, r1(v, 2)]))), for: s.targets, why: ctx.t(`repair.remedy.${s.remedy}.why`), before: state(s.before), after: state(s.after) })),
        left: state(out.final),
      });
    }
    case 'apply_fixes': {
      const remedies = input.remedies;
      if (!Array.isArray(remedies) || !remedies.every((x) => typeof x === 'string')) return fail('remedies must be a list of remedy ids');
      ctx.setUi((s) => ({ ...s, config: replay(s.config, remedies as string[]) }));
      return JSON.stringify({ applied: remedies });
    }
    case 'get_ecu': {
      const ecu = ui.config.ecu;
      const only = Array.isArray(input.maps) ? (input.maps as string[]) : null;
      const maps: Record<string, unknown> = {};
      for (const id of ECU_MAPS) {
        const m = ecu?.[id];
        if (!m || (only && !only.includes(id))) continue;
        const u = MAP_UNITS[id];
        maps[id] = {
          unit: u.unit, rpm: m.x,
          ...('y' in m ? { rows: u.rows, row_values: m.y } : {}),
          values: grid(m).map((row) => row.map((v) => r1(v * u.factor, 3))),
        };
      }
      const calibrations = await shippedGoals(config, ui.presetId);
      if (!loaded()) return REPLACED;
      return JSON.stringify({ enabled: !!ecu?.enabled, rev_limit_rpm: ecu?.revLimit ?? null, knock_control: ecu?.knockControl ?? null, maps, calibrations });
    }
    case 'set_ecu': {
      let out: EcuConfig | undefined;
      ctx.setUi((s) => {
        const n: UiState = JSON.parse(JSON.stringify(s));
        if (input.enabled === true) n.config.ecu = n.config.ecu ? { ...n.config.ecu, enabled: true } : defaultEcu(n.config);
        else if (input.enabled === false && n.config.ecu) n.config.ecu.enabled = false;
        if (n.config.ecu && typeof input.rev_limit_rpm === 'number' && input.rev_limit_rpm >= 1000) n.config.ecu.revLimit = Math.min(Math.round(input.rev_limit_rpm), 25000);
        if (n.config.ecu && typeof input.knock_control === 'boolean') n.config.ecu.knockControl = input.knock_control;
        out = n.config.ecu;
        return n;
      });
      return JSON.stringify({ enabled: !!out?.enabled, rev_limit_rpm: out?.revLimit ?? null, knock_control: out?.knockControl ?? null });
    }
    case 'set_ecu_map': {
      const id = input.map as EcuMapId;
      const u = MAP_UNITS[id];
      const m = ui.config.ecu?.[id as EcuMapId];
      if (!u) return fail(`map: one of ${ECU_MAPS.join(', ')}`);
      if (!ui.config.ecu?.enabled) return fail('the ECU is off: switch it on first (set_ecu)');
      if (!m) return fail(`this engine's ECU has no ${id} map`);
      const old = grid(m);
      let z: number[][];
      if (input.values !== undefined) {
        const v = input.values as number[][];
        if (!Array.isArray(v) || v.length !== old.length || v.some((row, j) => !Array.isArray(row) || row.length !== old[j].length || row.some((x) => !Number.isFinite(x)))) {
          return fail(`values must be ${old.length} rows × ${old[0].length} numbers, as get_ecu gives them`);
        }
        z = v.map((row) => row.map((x) => x / u.factor));
      } else {
        const scale = input.scale === undefined ? 1 : Number(input.scale), add = input.add === undefined ? 0 : Number(input.add);
        if (!Number.isFinite(scale) || !Number.isFinite(add) || (scale === 1 && add === 0)) return fail('give values, or scale and/or add');
        const num = (k: string, d: number) => (typeof input[k] === 'number' ? (input[k] as number) : d);
        const [r0, r1_] = [num('rpm_from', -Infinity), num('rpm_to', Infinity)];
        const [y0, y1] = [num('row_from', -Infinity), num('row_to', Infinity)];
        const ys = 'y' in m ? m.y : [0];
        let hit = 0;
        z = old.map((row, j) => row.map((x, i) => {
          if (m.x[i] < r0 || m.x[i] > r1_ || ys[j] < y0 || ys[j] > y1) return x;
          hit++;
          return x * scale + add / u.factor;
        }));
        if (!hit) return fail('no cell within those rpm and row ranges');
      }
      const clamped = z.map((row) => row.map((x) => inMapRange(id, x)));
      const next = ('y' in m ? { ...m, z: clamped } : { ...m, z: clamped[0] }) as Map1D & Map2D;
      ctx.setUi((s) => {
        const n: UiState = JSON.parse(JSON.stringify(s));
        if (n.config.ecu) (n.config.ecu as unknown as Record<string, unknown>)[id] = next;
        return n;
      });
      return JSON.stringify({ map: id, unit: u.unit, values: clamped.map((row) => row.map((x) => r1(x * u.factor, 3))) });
    }
    case 'apply_calibration': {
      const goal = input.goal as CalibrationGoal;
      if (!calibrationGoals(config).includes(goal)) return fail(`goals for this engine: ${calibrationGoals(config).join(', ')}`);
      const c = await findCalibration(config, ui.presetId, goal);
      if (!loaded()) return REPLACED;
      if (!c) return fail('no precalculated calibration for this engine as it is now (only the presets with their own hardware have them): the user can run the automatic calibration in the ECU tab, which takes minutes');
      ctx.setUi((s) => {
        const n: UiState = JSON.parse(JSON.stringify(s));
        n.config.ecu = JSON.parse(JSON.stringify(c.ecu));
        return n;
      });
      const limits = limitsFor(goal);
      const kind = isDieselConfig(config) ? 'diesel' : 'petrol';
      return JSON.stringify({
        goal,
        ...calibrationFigures(c),
        limits: { bmep_bar: limits.bmep[kind], peak_pressure_bar: limits.pMax[kind], exhaust_max_c: 980, compressor_tip_m_s: config.turbo ? compressorOf(config.turbo).maxTip - limits.tipBelow : null, ...(kind === 'diesel' ? { smoke_lambda: limits.smokeLambda } : {}) },
      });
    }
    case 'design_engine': {
      const use = input.use as DesignUse, power = Number(input.power_kw);
      if (!DESIGN_USES.includes(use)) return fail(`use must be one of ${DESIGN_USES.join(', ')}`);
      if (!Number.isFinite(power) || power < 5 || power > 1200) return fail('power_kw between 5 and 1200');
      const cylinders = input.cylinders === undefined ? undefined : Number(input.cylinders);
      if (cylinders !== undefined && ![1, 2, 3, 4, 5, 6, 8, 10, 12].includes(cylinders)) return fail('cylinders: 1, 2, 3, 4, 5, 6, 8, 10 or 12');
      const d = await designAndCheck({ use, power, cylinders }, ctx.evaluate, () => {});
      const fixed = await repair(d.config, ctx.evaluate, () => {}, 6, d.points, true);
      const final = replay(d.config, fixed.steps.map((s) => s.remedy));
      const id = `design-${ctx.designs.size + 1}`;
      ctx.designs.set(id, { config: final, template: designTemplate(use) });
      const fmt = (v: Record<string, number>) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, r1(x, Math.abs(x) < 10 ? 2 : 1)]));
      return JSON.stringify({
        design_id: id,
        decisions: d.decisions.map((x) => ctx.t(`design.why.${x.id}`, fmt(x.values))),
        corrections: fixed.steps.map((s) => ctx.t(`repair.remedy.${s.remedy}.name`, fmt(s.values))),
        engine: engineSummary(final, designTemplate(use)),
        result: {
          peak_power_kw: r1(fixed.final.peakPower / 1000), peak_torque_nm: r1(fixed.final.peakTorque),
          left: problemsLeft(fixed.final).map((x) => `${x.id} (${x.severity})`),
          ...(fixed.final.unsettled.length ? { unsettled_rpm: fixed.final.unsettled.map((x) => r1(x, 0)) } : {}),
        },
      });
    }
    case 'use_design': {
      const d = ctx.designs.get(String(input.design_id));
      if (!d) return fail('unknown design_id');
      // Nothing of the engine it replaces: its other fuel, its friction and altitude (the design was worked out without).
      ctx.place(designed(d.template, d.config));
      return JSON.stringify({ loaded: input.design_id });
    }
    default:
      return fail(`unknown tool ${name}`);
  }
}
