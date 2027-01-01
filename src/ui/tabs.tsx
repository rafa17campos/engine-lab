import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { StepPoint } from '../core/analysis';
import { cloneConfig, EngineConfig } from '../core/config';
import { twcWindow } from '../core/emissions';
import { LadderStep } from '../core/ideal';
import { CycleResult } from '../core/simulator';
import { Band, LineChart, Series } from './charts/LineChart';
import { deg, inHorsepower, num, pct, tempBoth } from './format';
import { EventsTable, Inspector } from './inspector';
import { WaveCheck } from './waves/waveCheck';
import type { PullPosition, SoundPoint } from './sound';
import { Intro } from './intro';
import { JobProgress, LearnProgress } from './progress';

const C1 = 'var(--series-1)', C2 = 'var(--series-2)', C3 = 'var(--series-3)', C4 = 'var(--series-4)';
const ANGLE_TICKS = [-180, -90, 0, 90, 180, 270, 360, 450, 540];
const DEAD_CENTRES = [0, 180, 360];
const fmtAngle = (v: number) => deg(v);

/* ---------------------------------------------------------------- Cycle */

export function CycleTab({ config, result, markerIndex, onPickIndex, onPickAngle }: { config: EngineConfig; result: CycleResult; markerIndex: number; onPickIndex: (i: number) => void; onPickAngle: (deg: number) => void }) {
  const { t } = useTranslation();
  const [log, setLog] = useState(false);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const tr = result.trace!;
  const s = useMemo(() => {
    const bar = tr.pressure.map((p) => p / 1e5);
    return {
      pv: [{ id: 'real', label: t('charts.real'), color: C1, x: tr.volume.map((v) => v * 1e6), y: bar }] as Series[],
      pTheta: [{ id: 'p', label: t('charts.pressureAngle'), color: C1, x: tr.theta, y: bar }] as Series[],
      lift: [
        { id: 'in', label: t('charts.intake'), color: C1, x: tr.theta, y: tr.liftIntake.map((l) => l * 1000) },
        { id: 'ex', label: t('charts.exhaust'), color: C2, x: tr.theta, y: tr.liftExhaust.map((l) => l * 1000) },
      ] as Series[],
      burned: [
        { id: 'xb', label: t('charts.burnProgress'), color: C1, x: tr.theta, y: tr.burned.map((v) => v * 100) },
        { id: 'gas', label: t('charts.burnedGas'), color: C2, x: tr.theta, y: tr.burnedGas.map((v) => v * 100), dashed: true },
      ] as Series[],
      temp: [{ id: 'T', label: t('charts.temperature'), color: C1, x: tr.theta, y: tr.temperature.map((k) => k - 273.15) }] as Series[],
      intakeSide: [
        { id: 'port', label: t('charts.atValve'), color: C1, x: tr.theta, y: tr.intakePortPressure.map((p) => p / 1e5) },
        { id: 'plenum', label: t('charts.intakeBox'), color: C2, x: tr.theta, y: tr.intakePressure.map((p) => p / 1e5) },
      ] as Series[],
      exhaustSide: [
        { id: 'port', label: t('charts.atValve'), color: C1, x: tr.theta, y: tr.exhaustPortPressure.map((p) => p / 1e5) },
        { id: 'plenum', label: t('charts.exhaustBox'), color: C2, x: tr.theta, y: tr.exhaustPressure.map((p) => p / 1e5) },
      ] as Series[],
    };
  }, [tr, t]);

  const strokes: Band[] = useMemo(
    () => [
      { from: -180, to: 0, label: t('strokes.compression'), kind: 'zone' },
      { from: 0, to: 180, label: t('strokes.power'), kind: 'zone' },
      { from: 180, to: 360, label: t('strokes.exhaust'), kind: 'zone' },
      { from: 360, to: 540, label: t('strokes.intake'), kind: 'zone' },
    ],
    [t],
  );
  const unlabelled = useMemo(() => strokes.map((b) => ({ ...b, label: '' })), [strokes]);
  const pickHint = t('charts.pickHint');
  const angleChart = {
    xLabel: t('charts.angle'),
    xTicks: ANGLE_TICKS,
    xDomain: [-180, 540] as [number, number],
    formatX: fmtAngle,
    onPick: onPickIndex,
    markerIndex,
    guides: DEAD_CENTRES,
    syncX: hoverX,
    onHoverX: setHoverX,
    pickHint,
  };
  const pMaxSummary = t('charts.summaryPeak', { value: num(result.pMax / 1e5, 1), unit: 'bar', angle: deg(result.pMaxAngle) });

  return (
    <div className="tab-body">
      <div className="inspect-row">
        <Inspector config={config} result={result} index={markerIndex} />
        <EventsTable config={config} result={result} current={tr.theta[Math.min(markerIndex, tr.theta.length - 1)]} onPick={onPickAngle} />
      </div>
      <div className="cycle-charts">
        <div className="pv-col">
          <LineChart
            title={t('charts.pv')}
            xLabel={t('charts.volume')}
            series={s.pv}
            xLog={log}
            yLog={log}
            hover="xy"
            height={log ? 420 : 420}
            markerIndex={markerIndex}
            onPick={onPickIndex}
            pickHint={pickHint}
            unit="bar"
            formatY={(v) => num(v, v > 0 && v < 1 ? 1 : 0)}
            summary={pMaxSummary}
          />
          <label className="check"><input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} /> {t('charts.logScale')}</label>
          <p className="note">{t(log ? 'charts.pvHelpLog' : 'charts.pvHelp')}</p>
        </div>
        <div className="stack">
          <LineChart {...angleChart} title={t('charts.pressureAngle')} series={s.pTheta} unit="bar" bands={strokes} height={170} hideXLabel summary={pMaxSummary} />
          <LineChart {...angleChart} title={t('charts.lift')} series={s.lift} unit="mm" bands={unlabelled} height={150} hideXLabel formatY={(v) => num(v, 0)} />
          <LineChart {...angleChart} title={t('charts.burned')} series={s.burned} unit="%" bands={unlabelled} height={170} yDomain={[0, 102]} formatY={(v) => num(v, 0)} />
        </div>
      </div>
      <details className="more">
        <summary>{t('charts.more')}</summary>
        <div className="grid2">
          <LineChart {...angleChart} title={t('charts.temperature')} series={s.temp} bands={unlabelled} formatTooltipY={(c) => tempBoth(c + 273.15)} summary={t('charts.summaryPeak', { value: num(Math.max(...tr.temperature) - 273.15, 0), unit: '°C', angle: '' })} />
          <LineChart {...angleChart} title={t('charts.intakeWaves')} series={s.intakeSide} unit="bar" bands={unlabelled} formatY={(v) => num(v, 2)} />
          <LineChart {...angleChart} title={t('charts.exhaustWaves')} series={s.exhaustSide} unit="bar" bands={unlabelled} formatY={(v) => num(v, 2)} />
        </div>
      </details>
      <WaveCheck config={config} result={result} />
    </div>
  );
}

/* ---------------------------------------------------------------- Ladder */

export function LadderTab({ result, ladder }: { result: CycleResult; ladder: LadderStep[] }) {
  const { t } = useTranslation();
  const [log, setLog] = useState(false);
  const max = Math.max(...ladder.map((l) => l.efficiency), 0.01);
  const tr = result.trace!;
  const series = useMemo(() => {
    const out: Series[] = [{ id: 'real', label: t('charts.real'), color: C1, x: tr.volume.map((v) => v * 1e6), y: tr.pressure.map((p) => p / 1e5) }];
    const idealStep = ladder.find((l) => l.id === 'otto' || l.id === 'diesel');
    const otto = idealStep?.pv;
    const fa = ladder.find((l) => l.id === 'fuelAir')?.pv;
    if (otto) out.push({ id: 'otto', label: t(idealStep!.id === 'diesel' ? 'charts.diesel' : 'charts.otto'), color: C2, x: otto.volume.map((v) => v * 1e6), y: otto.pressure.map((p) => p / 1e5), dashed: true });
    if (fa) out.push({ id: 'fuelAir', label: t('charts.fuelAir'), color: C3, x: fa.volume.map((v) => v * 1e6), y: fa.pressure.map((p) => p / 1e5) });
    return out;
  }, [ladder, tr, t]);

  return (
    <div className="tab-body">
      <Intro text={t('ladder.intro')} />
      <ol className="ladder">
        {ladder.map((step, i) => {
          const prev = i > 0 ? ladder[i - 1].efficiency : step.efficiency;
          const drop = prev - step.efficiency;
          return (
            <li key={step.id}>
              <div className="ladder-head">
                <span className="ladder-label">{t(`ladder.steps.${step.id}.label`)}</span>
                <span className="ladder-value">{pct(step.efficiency)} %</span>
                {i > 0 && Math.abs(drop) >= 0.0005 && (drop > 0
                  ? <span className="ladder-drop">{t('ladder.drop', { points: num(drop * 100, 1) })}</span>
                  : <span className="ladder-drop gain">{t('ladder.gain', { points: num(-drop * 100, 1) })}</span>)}
              </div>
              <div className="ladder-track">
                <div className="ladder-bar" style={{ width: `${(Math.max(step.efficiency, 0) / max) * 100}%` }} />
                {drop > 0 && <div className="ladder-lost" style={{ width: `${(drop / max) * 100}%` }} title={t('ladder.drop', { points: num(drop * 100, 1) })} />}
              </div>
              <p className="ladder-help">{t(`ladder.steps.${step.id}.help`)}</p>
            </li>
          );
        })}
      </ol>
      <LineChart title={t('charts.pvBook')} xLabel={t('charts.volume')} series={series} xLog={log} yLog={log} hover="xy" height={360} unit="bar" formatY={(v) => num(v, v > 0 && v < 1 ? 1 : 0)} />
      <label className="check"><input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} /> {t('charts.logScale')}</label>
    </div>
  );
}

/* ---------------------------------------------------------------- Dyno */

export interface SweepData {
  results: CycleResult[];
  configKey: string;
  /** Exhaust pulses per point, for the sound of a pull. */
  sounds?: SoundPoint[];
  config?: EngineConfig;
  /** Run in the quick mode (coarser rpm steps, looser settling). */
  quick?: boolean;
}

/** Engine speed, torque and power at the instant of the pull being heard. */
function PullReadout({ at, results, powerUnit, toPower }: { at: PullPosition; results: CycleResult[]; powerUnit: string; toPower: (w: number) => number }) {
  const { t } = useTranslation();
  const rs = [...results].sort((a, b) => a.rpm - b.rpm);
  let i = 0;
  while (i < rs.length - 2 && rs[i + 1].rpm <= at.rpm) i++;
  const a = rs[i], b = rs[Math.min(i + 1, rs.length - 1)];
  const f = b.rpm === a.rpm ? 0 : Math.min(Math.max((at.rpm - a.rpm) / (b.rpm - a.rpm), 0), 1);
  const lerp = (x: number, y: number) => x + (y - x) * f;
  const cut = at.phase === 'limiter' || at.phase === 'lift';
  return (
    <span className="pull-readout" aria-live="off">
      <b>{num(at.rpm)} rpm</b>
      {cut ? ` · ${t(at.phase === 'limiter' ? 'dyno.pullLimiter' : 'dyno.pullLift')}` : ` · ${num(lerp(a.torque, b.torque))} N·m · ${num(toPower(lerp(a.power, b.power)))} ${powerUnit}`}
    </span>
  );
}

export function DynoTab(props: {
  /** The same sweep with the full model, whatever the app's mode. */
  onRunFull: () => void;
  sweep: SweepData | null;
  baseline: SweepData | null;
  progress: JobProgress | null;
  /** Why the last run stopped before its end, if it did. */
  error: string | null;
  onCancel: () => void;
  stale: boolean;
  rpm: number;
  maxRpm: number;
  setMaxRpm: (v: number) => void;
  onRun: () => void;
  onPin: () => void;
  onClearPin: () => void;
  pulling: boolean;
  pullAt: PullPosition | null;
  onPull: () => void;
}) {
  const { t } = useTranslation();
  const { sweep, baseline } = props;
  const [hp, setHp] = useState(true);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const mk = (pick: (r: CycleResult) => number) => {
    const out: Series[] = [];
    if (sweep) out.push({ id: 'cur', label: t('dyno.current'), color: C1, x: sweep.results.map((r) => r.rpm), y: sweep.results.map(pick) });
    if (baseline) out.push({ id: 'base', label: t('dyno.baseline'), color: C2, x: baseline.results.map((r) => r.rpm), y: baseline.results.map(pick), dashed: true });
    return out;
  };
  const all = [...(sweep?.results ?? []), ...(baseline?.results ?? [])].map((r) => r.rpm);
  const xDomain: [number, number] = [Math.min(...all, 1000), Math.max(...all, props.maxRpm)];
  const common = {
    xLabel: t('dyno.rpm'),
    xDomain,
    // While a pull plays, the line follows the engine speed being heard.
    vlines: props.pullAt
      ? [{ x: props.pullAt.rpm, label: `▶ ${num(props.pullAt.rpm)} rpm`, kind: 'current' as const }]
      : [{ x: props.rpm, label: t('dyno.now', { rpm: num(props.rpm) }), kind: 'current' as const }],
    syncX: hoverX,
    onHoverX: setHoverX,
  };
  const peak = (pick: (r: CycleResult) => number) => {
    if (!sweep?.results.length) return undefined;
    const best = sweep.results.reduce((a, b) => (pick(b) > pick(a) ? b : a));
    return { value: pick(best), rpm: best.rpm };
  };
  const tq = peak((r) => r.torque);
  const pw = peak((r) => r.power);
  const powerUnit = hp ? t('units.hp') : 'kW';
  const toPower = (w: number) => (hp ? inHorsepower(w) : w / 1000);
  const rerun = sweep && props.stale;
  return (
    <div className="tab-body">
      <div className="toolbar">
        {props.progress
          ? <button onClick={props.onCancel}>■ {t('app.cancel')}</button>
          : <button className="primary" onClick={props.onRun}>{rerun ? t('dyno.rerun') : t('dyno.run')}</button>}
        <label>
          {t('dyno.maxRpm')}{' '}
          <select value={props.maxRpm} onChange={(e) => props.setMaxRpm(Number(e.target.value))}>
            {[...new Set([5000, 6000, 7000, 8000, 10000, 12000, 14000, 16000, 18000, 20000, props.maxRpm])].sort((a, b) => a - b).map((v) => <option key={v} value={v}>{num(v)}</option>)}
          </select>
        </label>
        <div className="seg" role="group" aria-label={t('dyno.powerUnit')}>
          <button className={hp ? 'active' : ''} aria-pressed={hp} onClick={() => setHp(true)}>{t('units.hp')}</button>
          <button className={!hp ? 'active' : ''} aria-pressed={!hp} onClick={() => setHp(false)}>kW</button>
        </div>
      {props.progress && <LearnProgress {...props.progress} label={t('dyno.running', { done: props.progress.done, total: props.progress.total })} />}
      {sweep?.quick && !props.progress && (
        <p className="hint">{t('dyno.quick')} <button className="link small" onClick={props.onRunFull}>{t('dyno.runFull')}</button></p>
      )}
        {sweep && !props.progress && !!sweep.sounds?.length && (
          <button onClick={props.onPull} aria-pressed={props.pulling} className={props.pulling ? 'active' : ''} title={t('dyno.pullHelp')}>
            {props.pulling ? `■ ${t('dyno.pullStop')}` : `🔊 ${t('dyno.pull')}`}
          </button>
        )}
        {props.pullAt && sweep && <PullReadout at={props.pullAt} results={sweep.results} powerUnit={powerUnit} toPower={toPower} />}
        {sweep && <button onClick={props.onPin}>{t('dyno.pin')}</button>}
        {baseline && <button onClick={props.onClearPin}>{t('dyno.clearPin')}</button>}
        {rerun && <span className="warn-text">⚠ {t('dyno.stale')}</span>}
        {props.error && <span className="warn-text" role="alert">⚠ {props.error}</span>}
      </div>
      {!sweep && !baseline ? (
        <p className="note">{t('dyno.empty')}</p>
      ) : (
        <>
          {tq && pw && (
            <p className="dyno-peaks">
              {t('dyno.peaks', {
                torque: num(tq.value, 0), torqueRpm: num(tq.rpm),
                power: num(toPower(pw.value), 0), unit: powerUnit, powerRpm: num(pw.rpm),
              })}
            </p>
          )}
          <div className="stack">
            <LineChart {...common} title={t('dyno.torque')} series={mk((r) => r.torque)} unit="N·m" height={220} hideXLabel />
            <LineChart {...common} title={t('dyno.power', { unit: powerUnit })} series={mk((r) => toPower(r.power))} unit={powerUnit} height={240} />
          </div>
          <details className="more">
            <summary>{t('dyno.more')}</summary>
            <div className="grid2">
              <LineChart {...common} title={t('dyno.ve')} series={mk((r) => r.volumetricEfficiency * 100)} unit="%" />
              <LineChart {...common} title={t('dyno.bsfc')} series={mk((r) => r.bsfc)} unit="g/kWh" />
            </div>
          </details>
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- Spark */

/** What a spark sweep is about: an engine at one point, whatever its spark. To use one it found does not make it old. */
export function sparkKey(e: EngineConfig): string {
  const c = cloneConfig(e);
  c.combustion.sparkAdvance = 0;
  if (c.ecu) delete c.ecu.spark;
  return JSON.stringify(c);
}

export interface SparkData {
  /** `sparkKey` of the engine swept. */
  key: string;
  points: { advance: number; result: CycleResult }[];
  mbt?: number;
  knockLimit?: number;
}

export function SparkTab(props: { data: SparkData | null; stale: boolean; current: number; progress: JobProgress | null; error: string | null; onRun: () => void; onCancel: () => void; onApply: (v: number) => void }) {
  const { t } = useTranslation();
  const d = props.data;
  // A sweep that stopped half way has points, but says nothing of the best spark or of the knock limit.
  const done = d && !props.progress && d.mbt !== undefined;
  const knocks = !!d?.points.some((p) => p.result.knock.occurs);
  const maxAdv = d ? Math.max(...d.points.map((p) => p.advance)) : 50;
  const minAdv = d ? Math.min(0, ...d.points.map((p) => p.advance)) : 0;
  const bands: Band[] = !done || !knocks ? [] : [{ from: d!.knockLimit ?? 0, to: maxAdv + 5, label: t('spark.knocking') }];
  const vlines = [
    { x: props.current, label: t('spark.now', { value: num(props.current, 1) }), kind: 'current' as const },
    ...(done && d!.mbt !== undefined ? [{ x: d!.mbt, label: t('spark.mbt', { value: num(d!.mbt, 1) }), kind: 'ref' as const }] : []),
    ...(done && knocks && d!.knockLimit !== undefined ? [{ x: d!.knockLimit, label: t('spark.knockLimit', { value: num(d!.knockLimit, 1) }), kind: 'alert' as const }] : []),
  ];
  const mbtSafe = done && d!.mbt !== undefined && (!knocks || (d!.knockLimit !== undefined && d!.mbt <= d!.knockLimit));
  return (
    <div className="tab-body">
      <div className="toolbar">
        {props.progress
          ? <button onClick={props.onCancel}>■ {t('app.cancel')}</button>
          : <button className={done ? '' : 'primary'} onClick={props.onRun}>{d ? t('spark.rerun') : t('spark.run')}</button>}
        {props.stale && !props.progress && <span className="warn-text">⚠ {t('dyno.stale')}</span>}
        {done && !props.stale && mbtSafe && (
          <button className="primary" onClick={() => props.onApply(d!.mbt!)}>{t('spark.useMbtSafe', { value: num(d!.mbt!, 1) })}</button>
        )}
        {done && !props.stale && !mbtSafe && d!.knockLimit !== undefined && (
          <>
            <button className="primary" onClick={() => props.onApply(d!.knockLimit!)}>{t('spark.useSafe', { value: num(d!.knockLimit, 1) })}</button>
            <button onClick={() => props.onApply(d!.mbt!)}>{t('spark.useMbtKnock', { value: num(d!.mbt!, 1) })}</button>
          </>
        )}
        {done && knocks && d!.knockLimit === undefined && <span className="warn-text">⚠ {t('spark.noSafe')}</span>}
        {props.error && <span className="warn-text" role="alert">⚠ {props.error}</span>}
      </div>
      {props.progress && <LearnProgress {...props.progress} label={t('spark.running', { done: props.progress.done, total: props.progress.total })} />}
      {!d ? (
        <p className="note">{t('spark.empty')}</p>
      ) : (
        <>
          <LineChart
            title={t('spark.torque')}
            xLabel={t('spark.advance')}
            series={[{ id: 'tq', label: t('spark.torque'), color: C1, x: d.points.map((p) => p.advance), y: d.points.map((p) => p.result.torque) }]}
            bands={bands}
            vlines={vlines}
            xDomain={[minAdv, 50]}
            formatX={fmtAngle}
            unit="N·m"
            height={320}
          />
          <p className="note">{t('spark.explain')}</p>
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- Energy */

export function EnergyTab({ result }: { result: CycleResult }) {
  const diesel = !!result.diesel;
  const { t } = useTranslation();
  const e = result.energy;
  const parts = [
    { id: 'brake', value: e.brake, color: C1 },
    { id: 'friction', value: e.friction, color: C4 },
    { id: 'wallHeat', value: e.wallHeat + e.coolerHeat, color: C3 },
    { id: 'exhaust', value: e.exhaust, color: C2 },
  ].map((p) => ({ ...p, share: e.fuel > 0 ? p.value / e.fuel : 0 }));
  const pumping = e.fuel > 0 ? e.pumping / e.fuel : 0;
  return (
    <div className="tab-body">
      <h3 className="section-title">{t('energy.title')}</h3>
      <div className="stack-bar">
        {parts.map((p) => (
          <div key={p.id} className="stack-seg" style={{ flexGrow: Math.max(p.share, 0), background: p.color }} title={`${t(`energy.${p.id}`)}: ${pct(p.share)} %`}>
            {p.share > 0.07 && <span>{pct(p.share, 0)} %</span>}
          </div>
        ))}
      </div>
      <table className="energy-table">
        <tbody>
          {parts.map((p) => (
            <tr key={p.id}>
              <td><span className="swatch" style={{ background: p.color }} /> {t(`energy.${p.id}`)}</td>
              <td className="num">{pct(p.share)} %</td>
              <td className="num">{num(p.value, 0)} J</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="callout">
        <b>{t('energy.pumpingTitle', { value: pct(pumping) })}</b>
        <p>{t(diesel ? 'energy.pumpingDiesel' : 'energy.pumping')}</p>
      </div>
    </div>
  );
}

const POLLUTANTS = ['co', 'hc', 'nox'] as const;
const SYMBOL = { co: 'CO', hc: 'HC', nox: 'NOx', pm: 'PM' };
const LAMBDA_AXIS = Array.from({ length: 121 }, (_, k) => 0.94 + k * 0.001);
/** Specific emissions: more digits for the small tailpipe values. */
const gkwh = (v: number) => num(v, v < 1 ? 3 : v < 10 ? 2 : 1);

export function EmissionsTab({ result }: { result: CycleResult }) {
  const { t } = useTranslation();
  const m = result.emissions;
  const cat = m.catalyst;
  const colors = { co: C1, hc: C2, nox: C3, pm: C4 };
  const windowSeries: Series[] = useMemo(() => {
    const w = LAMBDA_AXIS.map(twcWindow);
    return POLLUTANTS.map((k) => ({ id: k, label: t(`emissions.${k}`), color: colors[k], x: LAMBDA_AXIS, y: w.map((v) => v[k] * 100) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);
  const lambda = m.lambda;
  const dp = m.pressureDrop;
  const diesel = !!result.diesel;
  // Diesel aftertreatment: share removed is what the tailpipe value lacks (DOC, SCR, DPF together).
  const removed = (k: 'co' | 'hc' | 'nox' | 'pm') => {
    const a = m.engineOut[k], b = m.tailpipe[k];
    return a && b !== undefined && a > 0 ? 1 - b / a : 0;
  };
  const anyAt = !!cat || !!m.scr || dp.filter > 0;
  const rowsOf = diesel ? (['co', 'hc', 'nox', 'pm'] as const) : POLLUTANTS;
  return (
    <div className="tab-body">
      <h3 className="section-title">{t('emissions.title')}</h3>
      <table className="energy-table emissions-table">
        <thead>
          <tr>
            <th />
            <th className="num">{t('emissions.engineOut')}</th>
            <th className="num">{t('emissions.engineOutPpm')}</th>
            {anyAt && <th className="num">{t(diesel ? 'emissions.removedDiesel' : 'emissions.removed')}</th>}
            <th className="num">{t('emissions.tailpipe')}</th>
          </tr>
        </thead>
        <tbody>
          {rowsOf.map((k) => (
            <tr key={k}>
              <td><span className="swatch" style={{ background: colors[k] }} /> <b>{SYMBOL[k]}</b> <span className="pollutant-name">{t(`emissions.names.${k}`)}</span></td>
              <td className="num">{gkwh(m.engineOut[k] ?? 0)}</td>
              <td className="num">{k === 'pm' ? '' : num(m.ppm[k], 0)}</td>
              {anyAt && <td className="num">{pct(removed(k), 0)} %</td>}
              <td className="num"><b>{gkwh(m.tailpipe[k] ?? 0)}</b></td>
            </tr>
          ))}
          <tr>
            <td><b>CO₂</b></td>
            <td className="num">{num(m.co2, 0)}</td>
            <td />
            {anyAt && <td className="num">0 %</td>}
            <td className="num"><b>{num(m.co2, 0)}</b></td>
          </tr>
        </tbody>
      </table>
      <p className="hint">{t('emissions.units')}</p>
      {diesel ? (
        <div className="callout">
          <b>{t('emissions.dieselTitle')}</b>
          <p>{t('emissions.diesel')}</p>
          {cat && cat.lightOff < 0.95 && <p>{t('emissions.coldDiesel', { value: pct(cat.lightOff, 0) })}</p>}
          {m.scr && <p>{t('emissions.scrNow', { value: pct(m.scr.conversion, 0) })}</p>}
        </div>
      ) : cat ? (
        <>
          <LineChart
            title={t('emissions.windowTitle')}
            xLabel="λ"
            unit="%"
            series={windowSeries}
            height={240}
            xDomain={[0.94, 1.06]}
            yDomain={[0, 100]}
            xTicks={[0.94, 0.96, 0.98, 1, 1.02, 1.04, 1.06]}
            formatX={(v) => num(v, 2)}
            formatTooltipY={(v) => `${num(v, 0)} %`}
            vlines={[{ x: Math.min(Math.max(lambda, 0.94), 1.06), label: t('emissions.now', { lambda: num(lambda, 2) }), kind: 'current' }]}
            summary={t('emissions.windowSummary')}
          />
          <p className="hint">{t('emissions.windowHelp')}</p>
          {cat.lightOff < 0.95 && <div className="callout"><b>{t('emissions.coldTitle', { value: pct(cat.lightOff, 0) })}</b><p>{t('emissions.cold')}</p></div>}
        </>
      ) : (
        <div className="callout"><b>{t('emissions.noCatTitle')}</b><p>{t('emissions.noCat')}</p></div>
      )}
      {(dp.catalyst > 0 || dp.filter > 0) && (
        <div className="callout">
          <b>{t('emissions.backTitle', { value: num((dp.catalyst + dp.filter) / 1000, 1) })}</b>
          <p>
            {[dp.catalyst > 0 && t('emissions.backCat', { value: num(dp.catalyst / 1000, 1) }), dp.filter > 0 && t('emissions.backFilter', { value: num(dp.filter / 1000, 1) })].filter(Boolean).join(' · ')}
          </p>
          <p>{t('emissions.back')}</p>
        </div>
      )}
      <details className="hint-details">
        <summary>{t('emissions.howTitle')}</summary>
        <p className="hint">{t(diesel ? 'emissions.howDiesel' : 'emissions.how')}</p>
      </details>
    </div>
  );
}

export function configKey(c: EngineConfig): string {
  const copy = JSON.parse(JSON.stringify(c));
  copy.operating.rpm = 0;
  return JSON.stringify(copy);
}

/* ---------------------------------------------------------------- Turbo response */

export interface LagData {
  points: StepPoint[];
  /** The config it was computed for (rpm included). */
  key: string;
  /** Why it stopped before its end, if it did. */
  error?: string;
}

export function TurboTab(props: { data: LagData | null; busy: boolean; stale: boolean; rpm: number; fromPedal: number; seconds: number; startedAt: number; onRun: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const pts = props.data?.points ?? [];
  const last = pts[pts.length - 1];
  const target = pts.length > 1 ? pts[1].target : 0;
  const reached = pts.find((p) => p.time > 0 && target > 0 && p.boost >= 0.9 * target);
  const time = pts.map((p) => p.time);
  // While it runs, the whole time it may take; once done, the time it took (it stops when boost settles).
  const xDomain: [number, number] = [0, props.busy || !last ? props.seconds : Math.max(last.time, 0.5)];
  return (
    <div className="tab-body">
      <div className="toolbar">
        {props.busy
          ? <button onClick={props.onCancel}>■ {t('app.cancel')}</button>
          : <button className={props.data && !props.stale ? '' : 'primary'} onClick={props.onRun}>{t(props.data ? 'lag.rerun' : 'lag.run', { rpm: num(props.rpm, 0) })}</button>}
        {props.stale && <span className="note">{t('app.previousResult')}</span>}
        {props.data?.error && <span className="warn-text" role="alert">⚠ {props.data.error}</span>}
      </div>
      {/* It stops early once boost settles: the bar runs against the longest it may take. */}
      {props.busy && <LearnProgress done={last?.time ?? 0} total={props.seconds} startedAt={props.startedAt} label={t('lag.running', { time: num(last?.time ?? 0, 1) })} />}
      {!pts.length ? (
        <p className="note">{t('lag.empty', { rpm: num(props.rpm, 0), pedal: pct(props.fromPedal, 0) })}</p>
      ) : (
        <>
          {!props.busy && !props.data?.error && (
            <p className="lag-summary">
              {reached ? t('lag.t90', { value: num(reached.time, 2) }) : t('lag.never', { value: num(last.time, 1) })}
            </p>
          )}
          <LineChart
            title={t('lag.boost')}
            xLabel={t('lag.time')}
            hideXLabel
            series={[
              { id: 'boost', label: t('lag.boostSeries'), color: C1, x: time, y: pts.map((p) => p.boost / 1e5) },
              { id: 'target', label: t('lag.target'), color: C2, x: time, y: pts.map((p) => p.target / 1e5), dashed: true },
            ]}
            xDomain={xDomain}
            formatX={(v) => num(v, 1)}
            formatY={(v) => num(v, 2)}
            unit="bar"
            height={200}
          />
          <LineChart
            title={t('lag.torque')}
            xLabel={t('lag.time')}
            series={[{ id: 'torque', label: t('lag.torque'), color: C3, x: time, y: pts.map((p) => p.torque) }]}
            xDomain={xDomain}
            formatX={(v) => num(v, 1)}
            unit="N·m"
            height={200}
          />
          <p className="note">{t('lag.explain')}</p>
        </>
      )}
    </div>
  );
}
