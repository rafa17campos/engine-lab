import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BORE_PITCH, inertiaContributions, mountLoads, OrderAmplitude, reciprocatingMass, shakingForces, torqueIrregularity } from '../core/balance';
import { EngineConfig } from '../core/config';
import { defaultVehicle } from '../core/drive';
import { firingIntervals, firingOffsets, firingOrderOf, hasBanks } from '../core/layout';
import { CycleResult } from '../core/simulator';
import { BalanceStar } from './balanceStar';
import { LineChart, Series } from './charts/LineChart';
import { num } from './format';

const C1 = 'var(--series-1)', C2 = 'var(--series-2)', C3 = 'var(--series-3)', C4 = 'var(--series-4)';
const GROUP_COLORS = [C1, C2, C4, 'var(--series-5, #8e6bd6)'];
/** More groups than this and the first order shows as one line for all cylinders. */
const MAX_GROUPS = 4;
/** Below this share of one cylinder's own shaking a component counts as cancelled. */
const NEGLIGIBLE = 1e-3;
const ANGLE_TICKS = [0, 90, 180, 270, 360, 450, 540, 630, 720];

type Row = { id: 'force1' | 'force2' | 'moment1' | 'moment2'; amp: OrderAmplitude; unit: string; scale: number };

export function BalanceTab({ config, result, presetId, theta }: { config: EngineConfig; result: CycleResult; presetId: string; theta: number }) {
  const { t } = useTranslation();
  const rpm = config.operating.rpm;
  const [inertia, setInertia] = useState(() => defaultVehicle(presetId).engineInertia);
  const estimate = reciprocatingMass(config);
  const [massEdit, setMassEdit] = useState<{ estimate: number; grams: number } | undefined>();
  // A typed mass holds while the engine's own estimate stays the same.
  const mass = massEdit && massEdit.estimate === estimate ? massEdit.grams / 1000 : estimate;
  const b = useMemo(() => shakingForces(config, rpm, mass), [config, rpm, mass]);
  const r = config.cylinders.stroke / 2;
  const w = (rpm * Math.PI) / 30;
  // What one cylinder shakes with, to tell a cancelled component from a real one.
  const unit = b.mass * r * w * w;
  const lever = BORE_PITCH * config.cylinders.bore;
  const rows: Row[] = [
    { id: 'force1', amp: b.force[0], unit: 'N', scale: unit },
    { id: 'force2', amp: b.force[1], unit: 'N', scale: unit },
    { id: 'moment1', amp: b.moment[0], unit: 'N·m', scale: unit * lever },
    { id: 'moment2', amp: b.moment[1], unit: 'N·m', scale: unit * lever },
  ];
  const zero = (v: number, scale: number) => v < NEGLIGIBLE * scale;
  const cell = (v: number, row: Row) => (zero(v, row.scale) ? '0' : `${num(v, 0)} ${row.unit}`);
  // What it takes to cancel each row: nothing, counterweights, a shaft at crank speed, a pair at twice it.
  const remedies = rows.flatMap((row) => {
    const first = row.id.endsWith('1');
    const out: string[] = [];
    if (first && !zero(row.amp.withCrank, row.scale)) out.push(t(`balance.remedy.${row.id}.counterweights`));
    if (first && !zero(row.amp.againstCrank, row.scale)) out.push(t(`balance.remedy.${row.id}.shaft`));
    if (!first && !(zero(row.amp.withCrank, row.scale) && zero(row.amp.againstCrank, row.scale))) out.push(t(`balance.remedy.${row.id}.shafts`));
    return out;
  });

  // What the two mounts feel: both the same way is the whole engine shaking (a free force), one
  // against the other is end-to-end rocking (a free moment).
  const mounts = useMemo(() => mountLoads(config, rpm, mass), [config, rpm, mass]);
  const peak = (a: number[]) => Math.max(...a.map(Math.abs));
  const same = (a: number[], b: number[]) => peak(a.map((v, k) => (v + b[k]) / 2));
  const opposite = (a: number[], b: number[]) => peak(a.map((v, k) => (b[k] - v) / 2));
  const bounce = Math.max(same(mounts.upFront, mounts.upBack), same(mounts.sideFront, mounts.sideBack));
  const rock = Math.max(opposite(mounts.upFront, mounts.upBack), opposite(mounts.sideFront, mounts.sideBack));
  const quiet = NEGLIGIBLE * unit;
  const verdict = bounce < quiet && rock < quiet ? 'none' : rock < quiet ? 'bounce' : bounce < quiet ? 'rock' : rock > bounce ? 'rockMore' : 'bounceMore';
  const sideways = peak(mounts.sideFront) + peak(mounts.sideBack) > quiet;
  const mountSeries = (front: number[], back: number[]): Series[] => [
    { id: 'front', label: t('balance.mountFront'), color: C1, x: mounts.theta, y: front },
    { id: 'back', label: t('balance.mountBack'), color: C2, x: mounts.theta, y: back, dashed: true },
  ];
  const turnChart = { xLabel: t('charts.angle'), xTicks: [0, 90, 180, 270, 360], xDomain: [0, 360] as [number, number], formatX: (v: number) => `${num(v, 0)}°`, guides: [0], unit: 'N', height: 200, formatY: (v: number) => num(v, 0) };
  // The textbook picture: each group of cylinders moving in step, the second order, the sum.
  const banked = hasBanks(config);
  const [direction, setDirection] = useState<'up' | 'side'>('up');
  const dir = banked ? direction : 'up';
  const contrib = useMemo(() => inertiaContributions(config, dir), [config, dir]);
  const contribSeries = (moment: boolean): Series[] => {
    const x = contrib.theta;
    // Every group in both charts, same colour (a group in the middle draws a flat moment).
    const groups = contrib.groups;
    const first: Series[] = contrib.groups.length <= MAX_GROUPS
      ? groups.map((g, k) => ({ id: `g${k}`, label: t('balance.whyFirst', { cyls: g.cylinders.join(', ') }), color: GROUP_COLORS[k], x, y: moment ? g.moment : g.force }))
      : [{ id: 'first', label: t('balance.whyFirstAll'), color: C1, x, y: x.map((_, i) => contrib.groups.reduce((sum, g) => sum + (moment ? g.moment : g.force)[i], 0)) }];
    return [
      ...first,
      { id: 'second', label: t('balance.whySecond'), color: C3, x, y: moment ? contrib.secondMoment : contrib.second },
      { id: 'total', label: t('balance.whyTotal'), color: 'var(--text-primary)', x, y: moment ? contrib.totalMoment : contrib.total, dashed: true },
    ];
  };
  const whyChart = { xLabel: t('charts.angle'), xTicks: [0, 45, 90, 135, 180, 225, 270, 315, 360], xDomain: [0, 360] as [number, number], formatX: (v: number) => `${num(v, 0)}°`, guides: [0], height: 240, formatY: (v: number) => num(v, 2) };
  const peakOf = (a: number[]) => Math.max(...a.map(Math.abs));
  // A chart where everything cancels keeps a ±1 scale instead of zooming into nothing.
  const domainOf = (series: Series[]) => (Math.max(...series.map((x) => peakOf(x.y))) < 0.05 ? ([-1, 1] as [number, number]) : undefined);
  const forceSeries = contribSeries(false), momentSeries = contribSeries(true);
  const offsets = firingOffsets(config);
  const gaps = [...new Set(firingIntervals(offsets).map((g) => Math.round(g)))].sort((a, c) => a - c);
  const irr = useMemo(() => (result.trace ? torqueIrregularity(config, result.trace, rpm, inertia, mass) : undefined), [config, result.trace, rpm, inertia, mass]);
  const series: Series[] = irr
    ? [
        { id: 'gas', label: t('balance.gas'), color: C1, x: irr.theta, y: irr.gas },
        { id: 'inertia', label: t('balance.inertia'), color: C2, x: irr.theta, y: irr.inertia },
        { id: 'total', label: t('balance.total'), color: C3, x: irr.theta, y: irr.total },
      ]
    : [];

  return (
    <div className="tab-body">
      <h3 className="section-title">{t('balance.mountsTitle')}</h3>
      <p className="note">{t('balance.mountsIntro', { rpm: num(rpm, 0) })}</p>
      <div className="callout">
        <b>{t(`balance.verdict.${verdict}`)}</b>
        <p>{t(`balance.verdictHelp.${verdict}`, { bounce: num(bounce, 0), rock: num(rock, 0) })}</p>
      </div>
      <LineChart {...turnChart} title={t('balance.mountsUp')} series={mountSeries(mounts.upFront, mounts.upBack)} summary={t('balance.mountsSummary', { front: num(peak(mounts.upFront), 0), back: num(peak(mounts.upBack), 0) })} />
      {sideways && <LineChart {...turnChart} title={t('balance.mountsSide')} series={mountSeries(mounts.sideFront, mounts.sideBack)} summary={t('balance.mountsSummary', { front: num(peak(mounts.sideFront), 0), back: num(peak(mounts.sideBack), 0) })} />}

      <h3 className="section-title">{t('balance.whyTitle')}</h3>
      <p className="note">{t('balance.whyIntro', { lambda: num(contrib.lambda, 2) })}</p>
      <BalanceStar config={config} theta={theta} unitForce={unit} />
      {banked && (
        <label className="inline-input">
          {t('balance.whyDirection')}{' '}
          <select value={direction} onChange={(e) => setDirection(e.target.value as 'up' | 'side')}>
            <option value="up">{t('balance.dirUp')}</option>
            <option value="side">{t('balance.dirSide')}</option>
          </select>
        </label>
      )}
      <LineChart {...whyChart} title={t('balance.whyForces')} series={forceSeries} yDomain={domainOf(forceSeries)} summary={t('balance.whySummary', { total: num(peakOf(contrib.total), 2) })} />
      <LineChart {...whyChart} title={t('balance.whyMoments')} series={momentSeries} yDomain={domainOf(momentSeries)} summary={t('balance.whySummary', { total: num(peakOf(contrib.totalMoment), 2) })} />
      <p className="note">{t('balance.whyRead', { force: num(peakOf(contrib.total), 2), moment: num(peakOf(contrib.totalMoment), 2) })}</p>

      <h3 className="section-title">{t('balance.shakingTitle')}</h3>
      <p className="note">{t('balance.shakingIntro', { rpm: num(rpm, 0) })}</p>
      <label className="inline-input">
        {t('balance.massLabel')}{' '}
        <input type="number" className="num-input" min={20} max={5000} step={10} value={Math.round(mass * 1000)} onChange={(e) => Number(e.target.value) > 0 && setMassEdit({ estimate, grams: Number(e.target.value) })} /> g
        {' '}<span className="note">{t('balance.massEstimate', { mass: num(estimate * 1000, 0) })}</span>
      </label>
      <table className="energy-table balance-table">
        <thead>
          <tr>
            <th />
            <th className="num">{t('balance.withCrank')}</th>
            <th className="num">{t('balance.againstCrank')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>{t(`balance.${row.id}`)}</td>
              <td className="num">{cell(row.amp.withCrank, row)}</td>
              <td className="num">{cell(row.amp.againstCrank, row)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="callout">
        <b>{remedies.length ? t('balance.needs') : t('balance.balanced')}</b>
        {remedies.map((m) => <p key={m}>{m}</p>)}
      </div>

      <h3 className="section-title">{t('balance.torqueTitle')}</h3>
      <p className="note">
        {t('balance.firing', { order: firingOrderOf(offsets).join('-'), gaps: gaps.join(' / ') })}
      </p>
      {irr && (
        <>
          <LineChart
            title={t('balance.torqueChart')}
            xLabel={t('charts.angle')}
            series={series}
            xTicks={ANGLE_TICKS}
            xDomain={[0, 720]}
            formatX={(v) => `${num(v, 0)}°`}
            guides={[0]}
            unit="N·m"
            height={260}
            formatY={(v) => num(v, 0)}
            summary={t('balance.summary', { mean: num(irr.mean, 0), max: num(Math.max(...irr.total), 0), min: num(Math.min(...irr.total), 0) })}
          />
          <div className="callout">
            <b>{t('balance.swing', { delta: num(irr.delta * 100, irr.delta < 0.01 ? 2 : 1), rpm: num((irr.delta * rpm) / 2, irr.delta * rpm < 20 ? 1 : 0) })}</b>
            <p>{t('balance.swingHelp', { energy: num(irr.energy, 0), mean: num(irr.mean, 0) })}</p>
            <label className="inline-input">
              {t('balance.inertiaLabel')}{' '}
              <input type="number" className="num-input" min={0.005} max={2} step={0.01} value={inertia} onChange={(e) => Number(e.target.value) > 0 && setInertia(Number(e.target.value))} /> kg·m²
            </label>
          </div>
        </>
      )}
      <p className="note">{t('balance.assumptions', { pitch: num(BORE_PITCH, 2) })}</p>
    </div>
  );
}
