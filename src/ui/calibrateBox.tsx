import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../core/config';
import { EcuConfig, lookup1D } from '../core/ecu';
import { assembleEcu, calibrationGoals, calibrationPedals, calibrationRpms, CalibrationGoal, CellOutcome, hasBoostPhase, isDieselConfig } from '../core/calibrate';
import { num } from './format';
import { clock, LearnProgress, timeLeft } from './progress';
import { mapKey } from '../core/engineMap';
import { loadCalibration } from './calibrationCache';
import { CalibrationRun, forgetRun, restoreRun, saveRun, shownRun, workDone } from './calibrationRun';
import { useFinished } from './numField';
import { isQuick, usePrecision } from './precision';
import { CALIBRATION_POOL_SIZE, type useSimulation } from './useSimulation';

const LOCK = 'engine-lab-calibration';

/**
 * The steps in an order that mixes engine speeds (a golden-ratio stride): low speeds cost about twice
 * as much, and taken first they made the pace of the first minutes, and so the time left, far too slow.
 * The steps are independent, so the order does not change the result.
 */
function spread<T>(items: T[]): T[] {
  const phi = (Math.sqrt(5) - 1) / 2;
  return items.map((x, i) => [x, (i * phi) % 1] as const).sort((a, b) => a[1] - b[1]).map(([x]) => x);
}

/** Fraction of the work done, and whether the pace can be trusted yet: every core has finished a step. */
const calibrationProgress = (run: CalibrationRun) => ({ work: workDone(run), ready: run.done >= Math.min(CALIBRATION_POOL_SIZE, run.total) });

/** The calibration lives in the app, so it survives switching tabs; it is saved as it goes, so it survives a reload. */
export function useCalibration(sim: ReturnType<typeof useSimulation>) {
  const { t } = useTranslation();
  const [run, setRunState] = useState<CalibrationRun | null>(restoreRun);
  const [goal, setGoal] = useState<CalibrationGoal>(() => run?.goal ?? 'economy');
  const setRun = (r: CalibrationRun | null) => {
    setRunState(r);
    if (!r) forgetRun(); else saveRun(r);
  };

  /** Runs what is left of the run from the phase it is in. */
  const drive = (r: CalibrationRun) => {
    const { config, goal, quick } = r;
    const rpms = calibrationRpms(config);
    const pedals = calibrationPedals(config);
    const turbo = hasBoostPhase(config);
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
    const turbo = hasBoostPhase(config);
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

  /** The one that comes with the site for the engine and the goal on screen, if it has it. Apart from the user's own, which it never replaces. */
  const [shipped, setShipped] = useState<CalibrationRun | null>(null);
  const loadShipped = (config: EngineConfig) => {
    if (!config.ecu?.enabled) return;
    let live = true;
    loadCalibration(mapKey(config), goal).then((c) => {
      if (!live) return;
      const n = c ? c.cells.length + c.boosts.length : 0;
      setShipped(c && { config, goal, quick: false, phase: 'done', boosts: c.boosts, cells: c.cells, checked: [], done: n, total: n, startedAt: 0, ecu: c.ecu, shipped: c.seconds });
    });
    return () => { live = false; };
  };
  return {
    goal, setGoal, start, resume, cancel, loadShipped, busy,
    shown: (key: string) => shownRun(run, shipped, key, goal),
    discard: (r: CalibrationRun) => (r === shipped ? setShipped(null) : setRun(null)),
  };
}

/** Automatic calibration of the ECU maps for a goal, with the result to compare and apply. */
export function CalibrationBox({ cal, config, onApply }: { cal: ReturnType<typeof useCalibration>; config: EngineConfig; onApply: (ecu: EcuConfig) => void }) {
  const { t } = useTranslation();
  const finished = useFinished(config);
  const key = mapKey(config);
  const run = cal.shown(key);
  const [precision] = usePrecision();
  // Half done, it goes on in the mode it started in, whatever the app is in now.
  const quick = run && run.phase !== 'done' ? run.quick : precision === 'quick';
  const stale = !!run && mapKey(run.config) !== key;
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
      {quick && <p className="hint">{t('calibrate.quick')}</p>}
      <p className="hint">{t('calibrate.background')}</p>
      <div className="calibrate-actions">
        {cal.busy
          ? <button onClick={cal.cancel}>■ {t('calibrate.cancel')}</button>
          : <button className={run && run.phase !== 'done' ? '' : 'primary'} onClick={() => cal.start(finished())}>{t(run?.phase === 'done' ? 'calibrate.rerun' : 'calibrate.run')}</button>}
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
            mode: t(`precision.${run.quick ? 'quick' : 'full'}`),
          })}</p>
          <div className="calibrate-actions">
            <button className="primary" onClick={cal.resume}>▶ {t('calibrate.resume')}</button>
            <button onClick={() => cal.discard(run)}>{t('calibrate.discard')}</button>
          </div>
        </div>
      )}
      {run?.error && <p className="warn-text">⚠ {run.error}</p>}
      {run?.shipped !== undefined && run.phase === 'done' && <p className="hint">{t('calibrate.shipped', { minutes: num(run.shipped / 60, 0) })}</p>}
      {run?.phase === 'done' && run.quick && <p className="hint">{t('calibrate.madeQuick')}</p>}
      {run?.phase === 'done' && run.ecu && <CalibrationResult run={run} stale={stale} onApply={() => { onApply(run.ecu!); cal.discard(run); }} onDiscard={() => cal.discard(run)} />}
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
  /** Cells and boosts, before and after, that do not settle, or that do and are out of the limits. */
  const bad = (unsettled: boolean) => {
    const count = (k: 'before' | 'after') => [...run.cells, ...run.boosts].filter((c) => !c[k].ok && !!c[k].unsettled === unsettled).length;
    return { before: count('before'), after: count('after'), total: run.cells.length + run.boosts.length };
  };
  const unsettled = bad(true);
  const why = (o: CellOutcome) => (o.ok ? undefined : t(o.unsettled ? 'calibrate.notSettled' : 'calibrate.outOfLimits'));
  /** A boost, marked like the torque if what it was chosen by is not good. */
  const boost = (p: number, o: CellOutcome) => <span className={o.ok ? '' : 'cell-bad'} title={why(o)}>{num(p / 1e5, 2)}</span>;
  const changed = countChanges(run.config.ecu!, run.ecu!);
  return (
    <div className="calibrate-result">
      {stale && <p className="warn-text">⚠ {t('calibrate.stale')}</p>}
      <ul className="calibrate-summary">
        <li>{t('calibrate.summary.peak', { before: num(peak('before'), 0), after: num(peak('after'), 0), change: sign(pct(peak('after'), peak('before'))) })}</li>
        {part.length > 0 && <li>{t('calibrate.summary.partFuel', { change: sign(partFuel) })}</li>}
        <li>{t('calibrate.summary.limits', bad(false))}</li>
        {unsettled.before + unsettled.after > 0 && <li>{t('calibrate.summary.unsettled', unsettled)}</li>}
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
            const b0 = before ? lookup1D(before, c.rpm) : undefined;
            return (
              <tr key={c.rpm}>
                <td>{num(c.rpm)}</td>
                <td className={c.before.ok ? '' : 'cell-bad'} title={why(c.before)}>{num(c.before.torque, 0)}</td>
                <td className={c.after.ok ? '' : 'cell-bad'} title={why(c.after)}>{num(c.after.torque, 0)} <span className="hint">({sign(pct(c.after.torque, c.before.torque))})</span></td>
                <td>{num(c.before.bsfc, 0)}</td>
                <td>{num(c.after.bsfc, 0)}</td>
                {run.boosts.length > 0 && <td>{b && b0 !== undefined && <>{boost(b0, b.before)} → {boost(b.boost, b.after)}</>}</td>}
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
