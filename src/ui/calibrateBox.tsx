import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../core/config';
import { EcuConfig } from '../core/ecu';
import { assembleEcu, BoostResult, calibrationGoals, calibrationPedals, calibrationRpms, CalibrationGoal, CellResult, isDieselConfig } from '../core/calibrate';
import { num } from './format';
import { clock, LearnProgress, timeLeft } from './progress';
import { mapKey } from '../core/engineMap';
import { loadCalibration } from './calibrationCache';
import { isQuick, usePrecision } from './precision';
import { CALIBRATION_POOL_SIZE, type useSimulation } from './useSimulation';

export interface CalibrationRun {
  config: EngineConfig;
  goal: CalibrationGoal;
  /** Whether it searches in quick mode: the one the app was in when it started. */
  quick?: boolean;
  /** 'before': with a turbo, the cells once more on the engine as it was. */
  phase: 'boost' | 'cells' | 'check' | 'before' | 'done';
  boosts: BoostResult[];
  cells: CellResult[];
  /** Cells (by index) already run in the check or before phase. */
  checked: number[];
  done: number;
  total: number;
  /** performance.now() when it started, moved back by the time spent before a reload. */
  startedAt: number;
  /** performance.now() when the last step finished: the pace is measured up to it. */
  lastAt?: number;
  ecu?: EcuConfig;
  error?: string;
  /** Calibrated ahead of time and shipped with the site (stock engines), with how long it took. */
  shipped?: number;
}

/** A run saved cell by cell, so a reload or a tab the browser threw away can pick it up where it was. */
interface SavedRun extends Omit<CalibrationRun, 'startedAt' | 'lastAt'> {
  version: 1;
  /** Seconds of work so far. */
  elapsed: number;
}

const STORE = 'engine-lab-calibration';
const LOCK = 'engine-lab-calibration';

function save(r: CalibrationRun) {
  if (r.shipped !== undefined) return;
  const { startedAt, lastAt: _l, ...rest } = r;
  const saved: SavedRun = { ...rest, version: 1, elapsed: (performance.now() - startedAt) / 1000 };
  try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* full or blocked: the run goes on, unsaved */ }
}

function restore(): CalibrationRun | null {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? 'null') as SavedRun | null;
    if (!s || s.version !== 1 || !s.config) return null;
    const { elapsed, version: _v, ...rest } = s;
    const now = performance.now();
    return { ...rest, checked: rest.checked ?? [], startedAt: now - elapsed * 1000, lastAt: now };
  } catch { return null; }
}

const forget = () => { try { localStorage.removeItem(STORE); } catch { /* nothing to do */ } };

/**
 * The steps in an order that mixes engine speeds (a golden-ratio stride): low speeds cost about twice
 * as much, and taken first they made the pace of the first minutes, and so the time left, far too slow.
 * The steps are independent, so the order does not change the result.
 */
function spread<T>(items: T[]): T[] {
  const phi = (Math.sqrt(5) - 1) / 2;
  return items.map((x, i) => [x, (i * phi) % 1] as const).sort((a, b) => a[1] - b[1]).map(([x]) => x);
}

const hasTurbo = (config: EngineConfig) => !!config.turbo?.enabled && !!config.ecu?.boost;

/**
 * What each kind of step costs, relative to finding the values of one cell (measured on the presets):
 * a check runs the cell once, a boost search tries several pressures. Steps do not cost the same, so
 * the pace is measured in work, not in steps: otherwise the cheap checks at the end would make the
 * first estimates far too long.
 */
// In quick the cells take less, and the boost and the checks the same.
const checkCost = (run: CalibrationRun) => (run.quick ? 1 / 9 : 1 / 12); // full: 1/10 to 1/18, quick: 1/8 to 1/10 (1/19 without a turbo)
const boostCost = ({ config, quick }: CalibrationRun) => (isDieselConfig(config) ? (quick ? 1.65 : 1.2) : quick ? 0.7 : 0.45); // the diesel tries injection timings too

/** Fraction of the work done, and whether the pace can be trusted yet: every core has finished a step. */
export function calibrationProgress(run: CalibrationRun): { work: number; ready: boolean } {
  const checks = run.done - run.boosts.length - run.cells.length;
  const turbo = hasTurbo(run.config);
  const n = calibrationRpms(run.config).length * calibrationPedals(run.config).length;
  const boost = boostCost(run);
  const total = (turbo ? calibrationRpms(run.config).length * boost : 0) + n + (turbo ? 2 : 1) * n * checkCost(run);
  const done = run.boosts.length * boost + run.cells.length + checks * checkCost(run);
  return { work: total > 0 ? Math.min(1, done / total) : 0, ready: run.done >= Math.min(CALIBRATION_POOL_SIZE, run.total) };
}

/** The calibration lives in the app, so it survives switching tabs; it is saved as it goes, so it survives a reload. */
export function useCalibration(sim: ReturnType<typeof useSimulation>) {
  const { t } = useTranslation();
  const [run, setRunState] = useState<CalibrationRun | null>(restore);
  const [goal, setGoal] = useState<CalibrationGoal>(() => run?.goal ?? 'economy');
  const setRun = (r: CalibrationRun | null) => {
    setRunState(r);
    if (!r) forget(); else save(r);
  };

  /** Runs what is left of the run from the phase it is in. */
  const drive = (r: CalibrationRun) => {
    const { config, goal, quick } = r;
    const rpms = calibrationRpms(config);
    const pedals = calibrationPedals(config);
    const turbo = hasTurbo(config);
    const update = () => { r.lastAt = performance.now(); setRun({ ...r }); };
    const fail = (msg: string) => setRun({ ...r, error: msg });
    const next = (phase: CalibrationRun['phase']) => { r.phase = phase; r.checked = []; update(); drive(r); };
    // The cells run on the new boost: the engine as it was, with the boost map from the first phase.
    const boosted = turbo ? { ...config, ecu: assembleEcu(config, r.boosts, []) } : config;
    if (r.phase === 'boost') {
      const todo = spread(rpms.filter((rpm) => !r.boosts.some((b) => b.rpm === rpm)));
      sim.calibrate.run(
        todo.map((rpm) => ({ kind: 'calBoost' as const, config, rpm, goal })),
        (_i, m) => { r.boosts = [...r.boosts, m.boost]; r.done++; update(); },
        () => next('cells'),
        fail,
      );
    } else if (r.phase === 'cells') {
      const todo = spread(rpms.flatMap((rpm) => pedals.filter((pedal) => !r.cells.some((c) => c.rpm === rpm && c.pedal === pedal)).map((pedal) => ({ rpm, pedal }))));
      sim.calibrate.run(
        todo.map(({ rpm, pedal }) => ({ kind: 'calCell' as const, config: boosted, rpm, pedal, goal, quick })),
        (_i, m) => { r.cells = [...r.cells, m.cell]; r.done++; update(); },
        () => { r.ecu = assembleEcu(boosted, r.boosts, r.cells); next('check'); },
        fail,
      );
    } else if (r.phase === 'check' || r.phase === 'before') {
      // check: the cells again with the assembled maps, what applying them really gives.
      // before: with a turbo the cells ran on the new boost; their "before" again on the engine as it was.
      const after = r.phase === 'check';
      const cfg = after ? { ...boosted, ecu: r.ecu! } : config;
      const todo = spread(r.cells.map((_c, k) => k).filter((k) => !r.checked.includes(k)));
      sim.calibrate.run(
        todo.map((k) => ({ kind: 'calCheck' as const, config: cfg, rpm: r.cells[k].rpm, pedal: r.cells[k].pedal, goal })),
        (i, m) => {
          const k = todo[i];
          r.cells = r.cells.map((c, j) => (j === k ? { ...c, [after ? 'after' : 'before']: m.outcome } : c));
          r.checked = [...r.checked, k];
          r.done++;
          update();
        },
        () => (after && turbo ? next('before') : next('done')),
        fail,
      );
    }
  };

  const start = (config: EngineConfig) => {
    const rpms = calibrationRpms(config);
    const pedals = calibrationPedals(config);
    const turbo = hasTurbo(config);
    // Turbo: boost by rpm first, and the cells once more at the end on the original engine (their "before").
    const total = (turbo ? rpms.length : 0) + (turbo ? 3 : 2) * rpms.length * pedals.length;
    const r: CalibrationRun = { config, goal, quick: isQuick(), phase: turbo ? 'boost' : 'cells', boosts: [], cells: [], checked: [], done: 0, total, startedAt: performance.now() };
    // Asked on the click that starts it, the only moment a browser lets a page ask.
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    setRun(r);
    drive(r);
  };
  /** Picks up a saved run: the time already spent counts towards the pace. */
  const resume = () => {
    if (!run || run.phase === 'done' || sim.calibrate.busy) return;
    // The workers start afresh: the pace counts from now, with the time already spent.
    const now = performance.now();
    const r: CalibrationRun = { ...run, error: undefined, startedAt: now - ((run.lastAt ?? now) - run.startedAt), lastAt: now };
    setRun(r);
    drive(r);
  };
  const cancel = () => { sim.calibrate.cancel(); setRun(null); };

  // While it runs: a Web Lock, which keeps Chrome's Energy Saver from freezing the tab in the background,
  // and the progress with the time left in the tab title, to follow it from another tab.
  const busy = sim.calibrate.busy;
  const baseTitle = useRef(document.title);
  useEffect(() => {
    if (!busy || !navigator.locks) return;
    let release = () => {};
    navigator.locks.request(LOCK, () => new Promise<void>((res) => { release = res; })).catch(() => {});
    return () => release();
  }, [busy]);
  useEffect(() => {
    if (!busy || !run || run.phase === 'done') { document.title = baseTitle.current; return; }
    const { work, ready } = calibrationProgress(run);
    const percent = Math.floor(100 * work);
    const now = performance.now(), last = run.lastAt ?? now;
    const left = timeLeft(work, (last - run.startedAt) / 1000, ready, (now - last) / 1000);
    document.title = `${percent} %${left === null ? '' : ` · ${clock(left)}`} · ${t('calibrate.title')} · ${baseTitle.current}`;
  }, [busy, run, t]);
  useEffect(() => () => { document.title = baseTitle.current; }, []);
  // Done or failed with the tab out of sight: a notification, if the user allowed them.
  const phase = run?.phase, error = run?.error;
  useEffect(() => {
    if (!document.hidden || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (phase === 'done' && !run?.shipped) new Notification(t('calibrate.notify.done'), { body: t('calibrate.notify.doneBody') });
    else if (error) new Notification(t('calibrate.notify.failed'), { body: error });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, error]);

  /** A stock engine: its calibration for the goal may come with the site, ready to see. */
  const loadShipped = (config: EngineConfig) => {
    if (sim.calibrate.busy || !config.ecu?.enabled) return;
    // A run of the user's own, finished or half done, is never replaced behind their back.
    if (run && !run.shipped && (run.phase !== 'done' || (mapKey(run.config) === mapKey(config) && run.goal === goal))) return;
    const key = mapKey(config);
    let live = true;
    loadCalibration(key, goal).then((c) => {
      if (!live) return;
      if (!c) { setRunState((r) => (r?.shipped ? null : r)); return; }
      const n = c.cells.length + c.boosts.length;
      setRunState({ config, goal, phase: 'done', boosts: c.boosts, cells: c.cells, checked: [], done: n, total: n, startedAt: 0, ecu: c.ecu, shipped: c.seconds });
    });
    return () => { live = false; };
  };
  return { run, goal, setGoal, start, resume, cancel, loadShipped, busy, discard: () => setRun(null) };
}

/** Automatic calibration of the ECU maps for a goal, with the result to compare and apply. */
export function CalibrationBox({ cal, config, onApply }: { cal: ReturnType<typeof useCalibration>; config: EngineConfig; onApply: (ecu: EcuConfig) => void }) {
  const { t } = useTranslation();
  const run = cal.run;
  const [precision] = usePrecision();
  const stale = !!run && mapKey(run.config) !== mapKey(config);
  // Tick the clock while it runs.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!cal.busy) return;
    const h = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(h);
  }, [cal.busy]);
  const diesel = isDieselConfig(config);
  const goals = calibrationGoals(config);
  // A goal this engine does not offer (economy on a diesel) shows as its first one.
  const goal = goals.includes(cal.goal) ? cal.goal : goals[0];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (goal !== cal.goal && !cal.busy) cal.setGoal(goal); }, [goal]);
  const key = mapKey(config);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => cal.loadShipped(config), [key, cal.goal]);
  return (
    <section className="calibrate-box card">
      <h3>{t('calibrate.title')}</h3>
      <p className="hint">{t(diesel ? 'calibrate.introDiesel' : 'calibrate.intro')}</p>
      <div className="seg" role="radiogroup" aria-label={t('calibrate.goal')}>
        {goals.map((g) => (
          <button key={g} role="radio" aria-checked={goal === g} className={goal === g ? 'active' : ''} disabled={cal.busy} onClick={() => cal.setGoal(g)}>
            {t(`calibrate.goals.${g}`)}
          </button>
        ))}
      </div>
      <p className="hint">{t(`calibrate.goalHelp.${goal === 'power' && diesel ? 'powerDiesel' : goal}`)}</p>
      <p className="hint">{t(goal === 'stage1' ? 'calibrate.limitsStage1' : 'calibrate.limits')}</p>
      {(cal.busy ? run?.quick : precision === 'quick') && <p className="hint">{t('calibrate.quick')}</p>}
      <p className="hint">{t('calibrate.background')}</p>
      <div className="calibrate-actions">
        {cal.busy
          ? <button onClick={cal.cancel}>■ {t('calibrate.cancel')}</button>
          : <button className={run && run.phase !== 'done' ? '' : 'primary'} onClick={() => cal.start(config)}>{t(run?.phase === 'done' ? 'calibrate.rerun' : 'calibrate.run')}</button>}
        {run && cal.busy && <span className="hint">{t(`calibrate.phase.${run.phase === 'before' ? 'check' : run.phase}`)}</span>}
      </div>
      {run && cal.busy && <LearnProgress done={run.done} total={run.total} startedAt={run.startedAt} lastAt={run.lastAt} {...calibrationProgress(run)} />}
      {run && !cal.busy && run.phase !== 'done' && (
        <div className="calibrate-resume">
          <p className="hint">{t('calibrate.paused', {
            percent: num(100 * calibrationProgress(run).work, 0),
            elapsed: clock(((run.lastAt ?? performance.now()) - run.startedAt) / 1000),
            engine: t(`presets.${run.config.name}`, { defaultValue: run.config.name }).split(' · ')[0],
            goal: t(`calibrate.goals.${run.goal}`),
          })}</p>
          <div className="calibrate-actions">
            <button className="primary" onClick={cal.resume}>▶ {t('calibrate.resume')}</button>
            <button onClick={cal.discard}>{t('calibrate.discard')}</button>
          </div>
        </div>
      )}
      {run?.error && <p className="warn-text">⚠ {run.error}</p>}
      {run?.shipped !== undefined && run.phase === 'done' && <p className="hint">{t('calibrate.shipped', { minutes: num(run.shipped / 60, 0) })}</p>}
      {run?.phase === 'done' && run.ecu && <CalibrationResult run={run} stale={stale} onApply={() => { onApply(run.ecu!); cal.discard(); }} onDiscard={cal.discard} />}
    </section>
  );
}

function CalibrationResult({ run, stale, onApply, onDiscard }: { run: CalibrationRun; stale: boolean; onApply: () => void; onDiscard: () => void }) {
  const { t } = useTranslation();
  const full = run.cells.filter((c) => c.pedal >= 0.999).sort((a, b) => a.rpm - b.rpm);
  const part = run.cells.filter((c) => c.pedal < 0.999 && c.before.bsfc > 0 && Number.isFinite(c.before.bsfc) && Number.isFinite(c.after.bsfc));
  const pct = (a: number, b: number) => (100 * (a - b)) / Math.abs(b);
  const sign = (v: number) => `${v > 0 ? '+' : ''}${num(v, 1)} %`;
  // Part load: change in fuel per kWh, weighted equally per cell.
  const partFuel = part.length ? part.reduce((s, c) => s + pct(c.after.bsfc, c.before.bsfc), 0) / part.length : 0;
  const peak = (k: 'before' | 'after') => Math.max(...full.map((c) => c[k].torque));
  const outBefore = run.cells.filter((c) => !c.before.ok).length + run.boosts.filter((b) => !b.before.ok).length;
  const outAfter = run.cells.filter((c) => !c.after.ok).length + run.boosts.filter((b) => !b.after.ok).length;
  const changed = countChanges(run.config.ecu!, run.ecu!);
  return (
    <div className="calibrate-result">
      {stale && <p className="warn-text">⚠ {t('calibrate.stale')}</p>}
      <ul className="calibrate-summary">
        <li>{t('calibrate.summary.peak', { before: num(peak('before'), 0), after: num(peak('after'), 0), change: sign(pct(peak('after'), peak('before'))) })}</li>
        {part.length > 0 && <li>{t('calibrate.summary.partFuel', { change: sign(partFuel) })}</li>}
        <li>{t('calibrate.summary.limits', { before: outBefore, after: outAfter, total: run.cells.length + run.boosts.length })}</li>
        <li>{t('calibrate.summary.changed', { list: changed.map(([k, n]) => t('calibrate.summary.mapChanged', { map: t(`ecu.maps.${k}.name`), count: n })).join(', ') || t('calibrate.summary.none') })}</li>
      </ul>
      <table className="energy-table calibrate-table">
        <caption>{t('calibrate.fullPedal')}</caption>
        <thead>
          <tr>
            <th>rpm</th>
            <th>{t('calibrate.torqueBefore')}</th>
            <th>{t('calibrate.torqueAfter')}</th>
            <th>{t('calibrate.fuelBefore')}</th>
            <th>{t('calibrate.fuelAfter')}</th>
            {run.boosts.length > 0 && <th>{t('calibrate.boost')}</th>}
          </tr>
        </thead>
        <tbody>
          {full.map((c) => {
            const b = run.boosts.find((x) => x.rpm === c.rpm);
            const before = run.config.ecu?.boost;
            const b0 = before ? before.z[before.x.indexOf(c.rpm)] : undefined;
            return (
              <tr key={c.rpm}>
                <td>{num(c.rpm)}</td>
                <td className={c.before.ok ? '' : 'cell-bad'} title={c.before.ok ? undefined : t('calibrate.outOfLimits')}>{num(c.before.torque, 0)}</td>
                <td className={c.after.ok ? '' : 'cell-bad'} title={c.after.ok ? undefined : t('calibrate.outOfLimits')}>{num(c.after.torque, 0)} <span className="hint">({sign(pct(c.after.torque, c.before.torque))})</span></td>
                <td>{num(c.before.bsfc, 0)}</td>
                <td>{num(c.after.bsfc, 0)}</td>
                {run.boosts.length > 0 && <td>{b && b0 !== undefined ? `${num(b0 / 1e5, 2)} → ${num(b.boost / 1e5, 2)}` : ''}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="hint">{t('calibrate.tableHelp')}</p>
      <div className="calibrate-actions">
        <button className="primary" onClick={onApply}>{t('calibrate.apply')}</button>
        <button onClick={onDiscard}>{t('calibrate.discard')}</button>
      </div>
    </div>
  );
}

/** How many cells of each map the calibration changed. */
function countChanges(a: EcuConfig, b: EcuConfig): [string, number][] {
  const out: [string, number][] = [];
  for (const k of ['spark', 'lambda', 'enrich', 'boost', 'injection', 'smoke', 'egr', 'camIntake', 'camExhaust'] as const) {
    const ma = a[k], mb = b[k];
    if (!mb) continue;
    if (!ma) { out.push([k, mb.z.length]); continue; }
    const za = (ma.z as (number | number[])[]).flat(), zb = (mb.z as (number | number[])[]).flat();
    const n = za.filter((v, i) => Math.abs(v - zb[i]) > 1e-9).length;
    if (n) out.push([k, n]);
  }
  return out;
}
