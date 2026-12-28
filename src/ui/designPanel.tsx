import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../core/config';
import { isNote } from '../core/diagnostics';
import { DESIGN_USES, DesignBrief, DesignDecision, DesignUse, designAndCheck, designTemplate } from '../core/design';
import { Assessment, repair, RepairStep, replay, unsettledSpeeds } from '../core/repair';
import { num } from './format';
import { Cancelled, poolEvaluate } from './repairBox';
import type { useSimulation } from './useSimulation';

/** Power a first-time user would ask for, by use, kW. */
const DEFAULT_POWER: Record<DesignUse, number> = { city: 60, sport: 150, turboPetrol: 110, diesel: 110, motorcycle: 90, race: 500 };
const CYLINDERS = [1, 2, 3, 4, 5, 6, 8, 10, 12];

interface DesignRun {
  brief: DesignBrief;
  phase: 'design' | 'check' | 'done' | 'error';
  decisions?: DesignDecision[];
  drafts: { power: number; torque: number }[];
  config?: EngineConfig;
  steps: RepairStep[];
  final?: Assessment;
  progress?: { done: number; total: number };
  error?: string;
}

/** The form and the search live in the app: the search goes on in the simple mode, and is there on the way back. */
export function useDesign(sim: ReturnType<typeof useSimulation>) {
  const [use, setUse] = useState<DesignUse>('sport');
  const [power, setPower] = useState(DEFAULT_POWER.sport);
  const [cylinders, setCylinders] = useState<number | undefined>(undefined);
  const [run, setRun] = useState<DesignRun | null>(null);
  const live = useRef(0);
  const busy = run?.phase === 'design' || run?.phase === 'check';

  const start = () => {
    const id = ++live.current;
    const brief: DesignBrief = { use, power, cylinders };
    const r: DesignRun = { brief, phase: 'design', drafts: [], steps: [] };
    setRun({ ...r });
    const evaluate = poolEvaluate(sim.design, () => live.current === id, (p) => { r.progress = { done: p.done, total: p.total }; setRun({ ...r }); });
    designAndCheck(brief, evaluate, (d) => { r.decisions = d.decisions; r.config = d.config; r.drafts = [...r.drafts, { power: d.power, torque: d.torque }]; setRun({ ...r }); })
      .then((d) => {
        if (live.current !== id) return;
        r.phase = 'check';
        setRun({ ...r });
        return repair(d.config, evaluate, (s) => { r.steps = [...r.steps, s]; setRun({ ...r }); }, 6, d.points, true);
      })
      .then((res) => { if (res && live.current === id) setRun({ ...r, phase: 'done', final: res.final, progress: undefined }); })
      .catch((err) => { if (live.current === id && !(err instanceof Cancelled)) setRun({ ...r, phase: 'error', error: String(err.message ?? err) }); });
  };
  const stop = () => { live.current++; sim.design.cancel(); setRun(null); };
  /** As it opens the first time. */
  const reset = () => { stop(); setUse('sport'); setPower(DEFAULT_POWER.sport); setCylinders(undefined); };
  return { use, setUse, power, setPower, cylinders, setCylinders, run, busy, start, stop, reset };
}

/** Designing an engine from what it is for: the rules, then the simulator, then the repair. */
export function DesignPanel({ design, onUse, onClose }: {
  design: ReturnType<typeof useDesign>;
  /** The engine designed, and the preset its other settings came from. */
  onUse: (config: EngineConfig, template: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { use, setUse, power, setPower, cylinders, setCylinders, run, busy, start, stop } = design;
  // Two decimals below 10 (λ 0.88, 1.16 L), one below 100 (18.5 m/s, 72.2 mm), none above.
  const digits = (x: number) => (Number.isInteger(x) ? 0 : Math.abs(x) < 10 ? 2 : Math.abs(x) < 100 ? 1 : 0);
  const fmt = (v: Record<string, number>) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, num(x, digits(x))]));
  const finalConfig = run?.config && run.phase === 'done' ? replay(run.config, run.steps.map((s) => s.remedy)) : undefined;
  const left = run?.final ? [...run.final.geometry.map((d) => d.id), ...run.final.findings.filter((f) => !isNote(f.severity) || f.severity === 'warning').map((f) => f.id)].filter((id) => id !== 'notConverged') : [];
  const unsettled = finalConfig && run?.final ? unsettledSpeeds(finalConfig, run.final) : [];

  return (
    <section className="design card">
      <h2>{t('design.title')}</h2>
      <p className="hint">{t('design.intro')}</p>
      <div className="design-form">
        <div className="seg" role="radiogroup" aria-label={t('design.use')}>
          {DESIGN_USES.map((u) => (
            <button key={u} role="radio" aria-checked={use === u} className={use === u ? 'active' : ''} disabled={busy}
              onClick={() => { setUse(u); setPower(DEFAULT_POWER[u]); }}>{t(`design.uses.${u}`)}</button>
          ))}
        </div>
        <p className="hint">{t(`design.useHelp.${use}`)}</p>
        <label>{t('design.power')} <input type="number" min={5} max={1200} step={5} value={power} disabled={busy} onChange={(e) => setPower(Math.max(5, +e.target.value || 0))} /> kW <span className="hint">({num(power * 1.36, 0)} CV)</span></label>
        <label>{t('design.cylinders')} <select value={cylinders ?? ''} disabled={busy} onChange={(e) => setCylinders(e.target.value ? +e.target.value : undefined)}>
          <option value="">{t('design.auto')}</option>
          {CYLINDERS.map((n) => <option key={n} value={n}>{n}</option>)}
        </select></label>
        <div className="calibrate-actions">
          {busy
            ? <button onClick={stop}>■ {t('design.stop')}</button>
            : <button className="primary" onClick={start}>{t(run ? 'design.again' : 'design.run')}</button>}
          {busy && run?.progress && <span className="hint" role="status">{t(`design.phase.${run.phase}`, { done: run.progress.done, total: run.progress.total })}</span>}
          <button className="link" onClick={onClose}>{t('app.close')}</button>
        </div>
      </div>
      {run?.error && <p className="warn-text">⚠ {run.error}</p>}
      {run?.decisions && (
        <>
          <h3>{t('design.decisions')}</h3>
          <ol className="design-decisions">
            {run.decisions.map((d, i) => <li key={i}>{t(`design.why.${d.id}`, fmt(d.values))}</li>)}
          </ol>
        </>
      )}
      {run && run.drafts.length > 0 && (
        <p>{t('design.draft', { power: num(run.drafts[run.drafts.length - 1].power / 1000, 0), torque: num(run.drafts[run.drafts.length - 1].torque, 0), target: num(run.brief.power, 0) })}</p>
      )}
      {run && run.steps.length > 0 && (
        <>
          <h3>{t('design.checked')}</h3>
          <ol className="design-decisions">
            {run.steps.map((s, i) => (
              <li key={i}>
                <strong>{t(`repair.remedy.${s.remedy}.name`, fmt(s.values))}</strong>
                {' · '}{t('repair.for', { list: s.targets.map((id) => t(`repair.problem.${id}`, { defaultValue: id })).join(', ') })}
              </li>
            ))}
          </ol>
        </>
      )}
      {run?.phase === 'done' && run.final && finalConfig && (
        <>
          <p className="design-result">
            {t('design.result', {
              power: num(run.final.peakPower / 1000, 0), hp: num((run.final.peakPower / 1000) * 1.36, 0), torque: num(run.final.peakTorque, 0),
              litres: num((Math.PI / 4) * finalConfig.cylinders.bore ** 2 * finalConfig.cylinders.stroke * finalConfig.cylinders.count * 1000, 2),
              count: finalConfig.cylinders.count, limit: num(finalConfig.ecu?.revLimit ?? 0, 0), target: num(run.brief.power, 0),
            })}
          </p>
          {(left.length > 0 || !unsettled.length) && (
            <p className={left.length ? 'warn-text' : 'ok-text'}>
              {left.length ? t('design.left', { list: left.map((id) => t(`repair.problem.${id}`, { defaultValue: id })).join(', ') }) : t('design.healthy')}
            </p>
          )}
          {unsettled.length > 0 && <p className="warn-text">{t('repair.unsettled', { rpms: unsettled.map((r) => num(r, 0)).join(', ') })}</p>}
          <div className="calibrate-actions">
            <button className="primary" onClick={() => { onUse(finalConfig, designTemplate(run.brief.use)); onClose(); }}>{t('design.use_')}</button>
          </div>
          <p className="hint">{t('design.next')}</p>
        </>
      )}
    </section>
  );
}
