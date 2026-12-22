import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineConfig } from '../../core/config';
import { CycleResult } from '../../core/simulator';
import { LineChart, Series } from '../charts/LineChart';
import { deg, num } from '../format';
import { engineFigures, EngineRun, unfit } from './waveLab';

/** The operating point on screen, run again with one-dimensional pipes (singles only). */
export function WaveCheck({ config, result }: { config: EngineConfig; result: CycleResult }) {
  const { t } = useTranslation();
  const [state, setState] = useState<{ of: CycleResult; run: EngineRun | null | 'busy' } | null>(null);
  const worker = useRef<Worker | null>(null);
  const stop = () => { worker.current?.terminate(); worker.current = null; };
  // A new result makes a running check pointless.
  useEffect(() => stop, [result]);

  const start = () => {
    stop();
    setState({ of: result, run: 'busy' });
    const w = new Worker(new URL('./waveWorker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    const done = (run: EngineRun | null) => { setState({ of: result, run }); w.terminate(); };
    w.onmessage = (e: MessageEvent<{ run: EngineRun | null }>) => done(e.data.run);
    w.onerror = () => done(null);
    w.postMessage(engineFigures(config, result));
  };

  const shown = state?.of === result ? state.run : null;
  const run = shown === 'busy' ? null : shown;
  const charts = useMemo(() => {
    if (!run) return null;
    const tr = result.trace!;
    const pair = (y0: number[], y1: number[]): Series[] => [
      { id: 'lumped', label: t('waveCheck.lumped'), color: 'var(--series-2)', x: tr.theta, y: y0.map((p) => p / 1e5), dashed: true },
      { id: 'waves', label: t('waveCheck.waves'), color: 'var(--series-1)', x: run.theta, y: y1.map((p) => p / 1e5) },
    ];
    return { intake: pair(tr.intakePortPressure, run.intake), exhaust: pair(tr.exhaustPortPressure, run.exhaust) };
  }, [run, result, t]);

  if (unfit(config)) return null;
  const failed = state?.of === result && state.run === null;
  const swing = (p: number[]) => (Math.max(...p) - Math.min(...p)) / 1e5;
  const row = (label: string, a: number, b: number, digits: number, unit: string) => (
    <tr>
      <th scope="row">{label}</th>
      <td>{num(a, digits)} {unit}</td>
      <td>{num(b, digits)} {unit}</td>
      <td>{b >= a ? '+' : '−'}{num(Math.abs(b / a - 1) * 100, 0)} %</td>
    </tr>
  );
  const angle = { xLabel: t('charts.angle'), xTicks: [-180, 0, 180, 360, 540], xDomain: [-180, 540] as [number, number], formatX: (v: number) => deg(v), unit: 'bar', height: 200, formatY: (v: number) => num(v, 2) };

  return (
    <section className="wave-check" aria-live="polite">
      <h3 className="section-title">{t('waveCheck.title')}</h3>
      <p className="note">{t('waveCheck.intro')}</p>
      <div><button onClick={start} disabled={shown === 'busy'}>{t(shown === 'busy' ? 'waveCheck.busy' : 'waveCheck.run')}</button></div>
      {failed && <p className="note" role="alert">{t('waveCheck.failed')}</p>}
      {run && charts && (
        <>
          <div className="wave-table">
            <table>
              <thead><tr><td /><th scope="col">{t('waveCheck.lumped')}</th><th scope="col">{t('waveCheck.waves')}</th><th scope="col">{t('waveCheck.change')}</th></tr></thead>
              <tbody>
                {row(t('waveCheck.filling'), result.volumetricEfficiency * 100, run.filling * 100, 0, '%')}
                {row(t('waveCheck.intakeSwing'), swing(result.trace!.intakePortPressure), swing(run.intake), 2, 'bar')}
                {row(t('waveCheck.exhaustSwing'), swing(result.trace!.exhaustPortPressure), swing(run.exhaust), 2, 'bar')}
              </tbody>
            </table>
          </div>
          {!run.settled && <p className="note" role="alert">{t('waveCheck.unsettled')}</p>}
          <div className="grid2">
            <LineChart {...angle} title={t('waveCheck.intake')} series={charts.intake} />
            <LineChart {...angle} title={t('waveCheck.exhaust')} series={charts.exhaust} />
          </div>
          <div className="callout"><b>{t('waveCheck.which')}</b><p>{t('waveCheck.whichHelp')}</p></div>
          <p className="note">{t('waveCheck.limits')}</p>
        </>
      )}
    </section>
  );
}
