import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../core/config';
import { diagnoseRange, isNote, knockAtEdge, RangeFinding } from '../core/diagnostics';
import { fullLoadRpms } from '../core/drive';
import { CycleResult } from '../core/simulator';
import { figures, num } from './format';
import { Fix, SeverityIcon } from './inspector';
import { temperatures } from './temperatures';
import type { useSimulation } from './useSimulation';
import { Intro } from './intro';
import { useFinished } from './numField';
import { RepairBox, useRepair } from './repairBox';

interface DoctorData {
  config: EngineConfig;
  points: { rpm: number; result: CycleResult }[];
  total: number;
  findings?: RangeFinding[];
  error?: string;
}

/** Diagnosis state lives in the app, so it survives switching tabs. */
export function useDoctor(sim: ReturnType<typeof useSimulation>) {
  const [data, setData] = useState<DoctorData | null>(null);
  const run = (config: EngineConfig) => {
    const rpms = fullLoadRpms(config);
    const d: DoctorData = { config, points: [], total: rpms.length };
    setData(d);
    sim.doctor.run(
      rpms.map((rpm) => ({ kind: 'diagPoint' as const, config, rpm })),
      (_i, m) => { d.points = [...d.points, { rpm: m.rpm, result: m.result }].sort((a, b) => a.rpm - b.rpm); setData({ ...d }); },
      () => setData({ ...d, findings: diagnoseRange(config, d.points) }),
      (msg) => setData({ ...d, error: msg }),
    );
  };
  return { data, run, busy: sim.doctor.busy, cancel: sim.doctor.cancel };
}

/** Which findings colour which column of the table. */
const COLUMN_IDS: Record<string, string[]> = {
  pMax: ['pressure', 'pressureHigh'],
  retard: ['knockLimit', 'knock', 'knockEdge', 'knockRetard'],
  egt: ['exhaustHot', 'exhaustWarm'],
  tip: ['turboOverspeed'],
  bmep: ['bmepExtreme', 'bmepHigh'],
  boost: ['boostShort', 'compressorChoke', 'compressorSurge', 'restrictorLimit'],
};

/** The knock retard at a speed, or that it knocks when there is none: no ECU, no knock control, or no spark map for it. */
export function retardText(e: EngineConfig, r: CycleResult, t: (key: string) => string): string {
  const retard = r.ecu?.knockRetard ?? 0;
  if (retard === 0 && r.knock.occurs && !knockAtEdge(e, r)) return t('doctor.knocks');
  return r.ecu ? `${num(retard, 0)}°` : '—';
}

export function DoctorTab({ doctor, repair, config, stale, onRepair }: {
  doctor: ReturnType<typeof useDoctor>;
  repair: ReturnType<typeof useRepair>;
  config: EngineConfig;
  stale: boolean;
  onRepair: (remedies: string[]) => void;
}) {
  const { t } = useTranslation();
  const { data, busy } = doctor;
  const findings = data?.findings;
  // The repair starts from the diagnosis, if there is one of this same engine.
  const points = data && !stale && findings ? data.points : undefined;
  const finished = useFinished({ config, points });
  const turbo = !!data?.config.turbo?.enabled;
  const flag = (rpm: number, column: string): string => {
    const f = findings?.filter((x) => COLUMN_IDS[column].includes(x.id) && x.rpms.includes(rpm));
    if (!f?.length) return '';
    // Each speed by its own degree: a warning here stays a warning though the family is worse elsewhere.
    return f.some((x) => !isNote(x.severityAt[rpm] ?? x.severity)) ? 'cell-bad' : 'cell-warn';
  };
  const range = (rpms: number[]) => (rpms.length === 1 ? `${num(rpms[0], 0)}` : `${num(Math.min(...rpms), 0)}–${num(Math.max(...rpms), 0)}`);
  const counts = findings ? { bad: findings.filter((f) => !isNote(f.severity)).length, warn: findings.filter((f) => isNote(f.severity)).length } : null;

  return (
    <div className="tab-body doctor-tab">
      <Intro text={t('doctor.intro')} />
      <div className="toolbar">
        {busy
          ? <button onClick={doctor.cancel}>■ {t('doctor.cancel')}</button>
          : <button className={data && !stale ? '' : 'primary'} onClick={() => doctor.run(finished().config)}>{t(data ? 'doctor.rerun' : 'doctor.run')}</button>}
        {busy && data && <span className="hint" role="status">{t('doctor.progress', { done: data.points.length, total: data.total })}</span>}
        {stale && data && !busy && <span className="warn-text">⚠ {t('doctor.stale')}</span>}
        {data?.error && <span className="warn-text">⚠ {data.error}</span>}
      </div>

      {counts && (
        <div className={`doctor-summary ${counts.bad ? 'bad' : counts.warn ? 'warn' : 'ok'}`} role="status">
          <SeverityIcon severity={counts.bad ? 'damage' : counts.warn ? 'warning' : 'ok'} />
          <span>
            {counts.bad || counts.warn
              ? `${counts.bad ? t('doctor.summaryBad', { count: counts.bad }) : t('doctor.summaryNoBad')}${counts.warn ? ` · ${t('doctor.summaryWarn', { count: counts.warn })}` : ''}, ${t('doctor.summaryRange', { from: num(data!.points[0]?.rpm ?? 0, 0), to: num(data!.points[data!.points.length - 1]?.rpm ?? 0, 0) })}.`
              : t('doctor.allGood')}
          </span>
        </div>
      )}

      {findings && findings.length > 0 && (
        <ul className="doctor-findings">
          {findings.map((f) => (
            <li key={f.id} className={`diag ${f.severity}`}>
              <div className="diag-line">
                <SeverityIcon severity={f.severity} />
                <span className="diag-severity">{t(`diag.severity.${f.severity}`)}</span>
                <span className="diag-text">{t(`diag.items.${f.id}`, figures(f.values))}</span>
              </div>
              <div className="doctor-where">{t('doctor.where', { worst: num(f.worstRpm, 0), range: range(f.rpms), count: f.rpms.length, total: data!.points.length })}</div>
              {f.causedBy
                ? <span className="diag-fix">{t(`doctor.causedBy.${f.causedBy}`)}</span>
                : t(`diag.fix.${f.id}`, { defaultValue: '' }) && <Fix id={f.id} />}
            </li>
          ))}
        </ul>
      )}

      {(repair.run || (findings && !stale && (counts!.bad > 0 || counts!.warn > 0))) && (
        <RepairBox repair={repair} config={config} points={points} onStart={() => { const { config, points } = finished(); repair.start(config, points); }} onApply={onRepair} />
      )}

      {data && data.points.length > 0 && (
        <table className="energy-table doctor-table">
          <thead>
            <tr>
              <th>rpm</th><th>{t('doctor.col.torque')}</th><th>{t('doctor.col.power')}</th><th>{t('doctor.col.bmep')}</th>
              {turbo && <th>{t('doctor.col.boost')}</th>}
              <th>{t('doctor.col.pMax')}</th><th>{t('doctor.col.retard')}</th><th>{t('doctor.col.egt')}</th>
              {turbo && <th>{t('doctor.col.tip')}</th>}
            </tr>
          </thead>
          <tbody>
            {data.points.map(({ rpm, result: r }) => (
              <tr key={rpm}>
                <td>{num(rpm, 0)}</td>
                <td>{num(r.torque, 0)} N·m</td>
                <td>{num(r.power / 1000, 0)} kW</td>
                <td className={flag(rpm, 'bmep')}>{num(r.bmep / 1e5, 1)} bar</td>
                {turbo && <td className={flag(rpm, 'boost')}>{num((r.turbo?.boost ?? 0) / 1e5, 2)} bar</td>}
                <td className={flag(rpm, 'pMax')}>{num(r.pMax / 1e5, 0)} bar</td>
                <td className={flag(rpm, 'retard')}>{retardText(data.config, r, t)}</td>
                <td className={flag(rpm, 'egt')}>{num(r.meanExhaustTemperature - 273.15, 0)} °C</td>
                {turbo && <td className={flag(rpm, 'tip')}>{num(r.turbo?.tipSpeed ?? 0, 0)} m/s</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && data.points.length > 0 && <p className="hint">{t('doctor.tableHelp')}</p>}

      {data && data.points.length > 0 && (() => {
        // Temperatures along the gas's way, one row each, one column per speed.
        const ids = temperatures(data.points[0].result, data.config).map((x) => x.id);
        const at = (r: CycleResult) => new Map(temperatures(r, data.config).map((x) => [x.id, x.kelvin]));
        const cols = data.points.map((p) => ({ rpm: p.rpm, temps: at(p.result) }));
        return (
          <>
            <h3 className="section-title">{t('doctor.temperatures')}</h3>
            <table className="energy-table doctor-table doctor-temps">
              <thead><tr><th>°C</th>{cols.map((c) => <th key={c.rpm}>{num(c.rpm, 0)}</th>)}</tr></thead>
              <tbody>
                {ids.map((id) => (
                  <tr key={id}>
                    <td title={t(`temperatures.help.${id}`)}>{t(`temperatures.${id}`)}</td>
                    {cols.map((c) => <td key={c.rpm} className={id === 'exhaust' ? flag(c.rpm, 'egt') : ''}>{num((c.temps.get(id) ?? NaN) - 273.15, 0)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">{t('doctor.temperaturesHelp')}</p>
          </>
        );
      })()}
    </div>
  );
}
