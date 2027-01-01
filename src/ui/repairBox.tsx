import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../core/config';
import { fullLoadRpms } from '../core/drive';
import { isNote } from '../core/diagnostics';
import { Assessment, hasProblems, ofEngine, Points, problemsLeft, repair, RepairStep } from '../core/repair';
import { figures, num, problemName } from './format';
import type { useSimulation } from './useSimulation';

interface RepairRun {
  config: EngineConfig;
  steps: RepairStep[];
  /** Step being searched, and the points of its simulations done so far. */
  searching?: { step: number; changes: number; done: number; total: number };
  final?: Assessment;
  stuck?: boolean;
  error?: string;
}

export class Cancelled extends Error {}

type Pool = ReturnType<typeof useSimulation>['repair'];

/**
 * Simulates engines at their diagnosis speeds on a worker pool, for the repair and design
 * searches. `live` says whether the search that asked is still wanted.
 */
export function poolEvaluate(pool: Pool, live: () => boolean, onProgress: (p: { changes: number; done: number; total: number }) => void) {
  return (configs: EngineConfig[]) => new Promise<Points[]>((resolve, reject) => {
    const jobs = configs.flatMap((c, ci) => fullLoadRpms(c).map((rpm) => ({ ci, rpm })));
    const out: Points[] = configs.map(() => []);
    let done = 0;
    onProgress({ changes: configs.length, done, total: jobs.length });
    pool.run(
      jobs.map((j) => ({ kind: 'diagPoint' as const, config: configs[j.ci], rpm: j.rpm })),
      (i, m) => {
        if (!live()) return;
        out[jobs[i].ci].push({ rpm: m.rpm, result: m.result });
        onProgress({ changes: configs.length, done: ++done, total: jobs.length });
      },
      () => (live() ? resolve(out.map((p) => p.sort((a, b) => a.rpm - b.rpm))) : reject(new Cancelled())),
      (msg) => reject(new Error(msg)),
    );
  });
}

/** The repair search lives in the app, so it survives switching tabs. */
export function useRepair(sim: ReturnType<typeof useSimulation>) {
  const [run, setRun] = useState<RepairRun | null>(null);
  const live = useRef(0);
  const start = (config: EngineConfig, points?: Points) => {
    const id = ++live.current;
    const r: RepairRun = { config, steps: [] };
    setRun({ ...r });
    const evaluate = poolEvaluate(sim.repair, () => live.current === id, (p) => {
      r.searching = { step: r.steps.length + 1, ...p };
      setRun({ ...r });
    });
    repair(config, evaluate, (step) => { r.steps = [...r.steps, step]; setRun({ ...r }); }, 6, points)
      .then((res) => { if (live.current === id) setRun({ ...r, searching: undefined, final: res.final, stuck: res.stuck }); })
      .catch((err) => { if (live.current === id && !(err instanceof Cancelled)) setRun({ ...r, searching: undefined, error: String(err.message ?? err) }); });
  };
  const cancel = () => { live.current++; sim.repair.cancel(); setRun((r) => (r ? { ...r, searching: undefined, stuck: true, final: r.steps[r.steps.length - 1]?.after } : r)); };
  return { run, start, cancel, busy: !!run?.searching, discard: () => setRun(null) };
}

/** An engine whatever point it is at: the search runs it over its whole range at full pedal. */
const engineKey = (e: EngineConfig) => JSON.stringify({ ...e, operating: undefined });

/** Problems that matter (not the notes that are only information), by how bad. */
function tally(a: Assessment, speeds: number) {
  const findings = a.findings.filter(ofEngine);
  const all = [...a.geometry.map((d) => d.severity), ...findings.map((f) => f.severity)];
  // How widespread: the speeds where something serious shows (a geometry problem is at all of them).
  const at = new Set<number>();
  for (const f of findings) for (const rpm of f.rpms) if (!isNote(f.severityAt[rpm] ?? f.severity)) at.add(rpm);
  const where = a.geometry.some((d) => !isNote(d.severity)) ? speeds : at.size;
  return { bad: all.filter((s) => !isNote(s)).length, notes: all.filter((s) => s === 'warning').length, where };
}

/** Says where a diesel does not settle; nothing if it does everywhere. */
export function Unsettled({ of: { unsettled } }: { of: Assessment }) {
  const { t } = useTranslation();
  return unsettled.length ? <p className="warn-text">{t('repair.unsettled', { rpms: unsettled.map((r) => num(r, 0)).join(', ') })}</p> : null;
}

export function RepairBox({ repair: rep, config, points, onApply }: {
  repair: ReturnType<typeof useRepair>;
  config: EngineConfig;
  /** The diagnosis of this same engine, if there is one: the search starts from it. */
  points?: Points;
  /** The remedies, in order, to apply to the engine being edited. */
  onApply: (remedies: string[]) => void;
}) {
  const { t } = useTranslation();
  const run = rep.run;
  // The steps were tried one after the other on that engine: on another, they are untried.
  const stale = !!run && engineKey(run.config) !== engineKey(config);
  const state = (a: Assessment) => {
    const c = tally(a, points?.length ?? 9);
    return t(c.bad ? 'repair.stateBad' : 'repair.state', { bad: c.bad, where: c.where, notes: c.notes, power: num(a.peakPower / 1000, 0), torque: num(a.peakTorque, 0) });
  };
  const left = run?.final ? problemsLeft(run.final) : [];
  const clean = !left.length && !run?.final?.unsettled.length;
  const list = left.map((x) => problemName(t, x.id, x.values)).join(', ');
  const apply = (k: number) => { onApply(run!.steps.slice(0, k).map((s) => s.remedy)); rep.discard(); };
  return (
    <section className="repair-box card">
      <h3>{t('repair.title')}</h3>
      <p className="hint">{t('repair.intro')}</p>
      <div className="calibrate-actions">
        {rep.busy
          ? <button onClick={rep.cancel}>■ {t('repair.cancel')}</button>
          : <button className="primary" onClick={() => rep.start(config, points)}>{t(run ? 'repair.rerun' : 'repair.run')}</button>}
        {run?.searching && (
          <span className="hint" role="status">
            {t('repair.progress', { step: run.searching.step, count: run.searching.changes, done: run.searching.done, total: run.searching.total })}
          </span>
        )}
      </div>
      {run?.error && <p className="warn-text">⚠ {run.error}</p>}
      {stale && <p className="warn-text">⚠ {t('repair.stale')}</p>}
      {run && run.steps.length > 0 && (
        <ol className="repair-steps">
          {run.steps.map((s, i) => (
            <li key={i}>
              <div className="repair-change">
                <strong>{t(`repair.remedy.${s.remedy}.name`, figures(s.values))}</strong>
                <span className="hint"> · {t('repair.for', { list: s.targets.map((id) => problemName(t, id)).join(', ') })}</span>
              </div>
              <p className="hint">{t(`repair.remedy.${s.remedy}.why`)}</p>
              <p className="repair-result">{state(s.before)} → {state(s.after)}</p>
              {s.tried.length > 1 && (
                <p className="hint">{t('repair.tried', { list: s.tried.slice(1).map((x) => t(`repair.remedy.${x.remedy}.short`)).join(', ') })}</p>
              )}
              {!rep.busy && run.final && i < run.steps.length - 1 && (
                <>
                  <Unsettled of={s.after} />
                  <button disabled={stale} onClick={() => apply(i + 1)}>{t('repair.applyUpTo', { count: i + 1 })}</button>
                </>
              )}
            </li>
          ))}
        </ol>
      )}
      {run?.final && !rep.busy && (
        <>
          {run.steps.length === 0 && clean && <p className="hint">{t('repair.nothing')}</p>}
          {run.steps.length === 0 && hasProblems(run.final) && <p className="warn-text">{t('repair.noneHelps')}</p>}
          {run.steps.length > 0 && hasProblems(run.final) && <p className="warn-text">{t('repair.left', { list })}</p>}
          {!hasProblems(run.final) && left.length > 0 && <p className="warn-text">{t('repair.noRemedy', { list })}</p>}
          {run.steps.length > 0 && clean && <p className="ok-text">{t('repair.fixed')}</p>}
          <Unsettled of={run.final} />
          {run.steps.length > 0 && (
            <div className="calibrate-actions">
              <button className="primary" disabled={stale} onClick={() => apply(run.steps.length)}>{t('repair.applyAll', { count: run.steps.length })}</button>
              <button onClick={rep.discard}>{t('repair.discard')}</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
