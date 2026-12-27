import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineView, strokeOf } from '../EngineView';
import type { UiState } from '../params';
import { Spinner, StaleZone } from '../stale';
import type { PointOutput, useSimulation } from '../useSimulation';
import { Controls } from './Controls';
import { EngineCards } from './EngineCards';
import { Experiments } from './Experiments';
import { FigureTiles } from './FigureTiles';
import { Now } from './Now';
import type { SimpleModeState } from './useSimpleMode';

/** Seconds on one point from which the screen says it is a slow one. */
const LONG = 4;

interface Props {
  ui: UiState;
  sim: ReturnType<typeof useSimulation>;
  simple: SimpleModeState;
  /** The figures shown are for an engine or a point left behind; `stale`, for long enough to say so. */
  pending: boolean;
  stale: boolean;
  /** Crank position of the animation, in degrees from the start of the trace. */
  index: number;
  playing: boolean;
  setPlaying: (on: boolean) => void;
  soundOn: boolean;
  setSoundOn: (on: boolean) => void;
  onMove: (key: 'throttle' | 'rpm', value: number) => void;
  /** The language switch, shared with the complete mode. */
  language: React.ReactNode;
  sourceUrl?: string;
}

/** The whole app on one screen, for someone who knows nothing about engines. */
export function SimpleMode({ ui, sim, simple, pending, stale, index, playing, setPlaying, soundOn, setSoundOn, onMove, language, sourceUrl }: Props) {
  const { t } = useTranslation();
  const out = sim.output;
  const busy = !out || stale;
  return (
    <div className="app simple">
      <header>
        <h1>{t('app.title')}</h1>
        <div className="header-controls">
          {language}
          <button className="primary" title={t('simple.leaveHelp')} onClick={() => simple.show(false)}>{t('simple.leave')} <span className="simple-arrow" aria-hidden>→</span></button>
        </div>
      </header>
      <p className="simple-intro">{t('simple.intro')}</p>
      <EngineCards current={simple.own ? null : ui.presetId} own={simple.state.own} open={simple.state.open} onPick={simple.pickEngine} onPickOwn={simple.pickOwn} />
      {sim.error && <div className="error">{sim.error}</div>}
      <main className="simple-main">
        <div className="simple-look">
          <Drawing out={out} stale={stale} index={index} playing={playing} setPlaying={setPlaying} />
          <StaleZone stale={stale} className="simple-figures-zone"><FigureTiles r={out?.result} /></StaleZone>
        </div>
        <Controls ui={ui} onMove={onMove} />
        <div className="simple-actions">
          <button aria-pressed={soundOn} disabled={!out} title={t('anim.soundHelp')} onClick={() => setSoundOn(!soundOn)}>
            <span aria-hidden>{soundOn ? '🔇' : '🔊'}</span> {t(soundOn ? 'simple.controls.quiet' : 'simple.controls.hear')}
          </button>
          {/* What else can be done with the engine as it is goes here, beside its sound. */}
        </div>
        <section className="simple-now card">
          <div className="simple-now-head">
            <h2>{t('simple.now.title')}</h2>
            <span className={`simple-busy${busy ? ' on' : ''}`} role="status">{busy && <><Spinner /> {t((sim.live?.seconds ?? 0) > LONG ? 'simple.computingLong' : 'simple.computing')}</>}</span>
          </div>
          <StaleZone stale={stale}><Now out={out} /></StaleZone>
        </section>
      </main>
      <Experiments ui={ui} sim={sim} out={pending ? null : out} simple={simple} />
      <footer className="hint">
        <p>{t('simple.about')} {t('about.license')}{sourceUrl && <> <a href={sourceUrl} target="_blank" rel="noreferrer">{t('about.source')}</a></>}</p>
      </footer>
    </div>
  );
}

/** The cutaway with the stroke it is on, or its place while the first point computes. */
const Drawing = memo(function Drawing({ out, stale, index, playing, setPlaying }: { out: PointOutput | null; stale: boolean; index: number; playing: boolean; setPlaying: (on: boolean) => void }) {
  const { t } = useTranslation();
  const r = out?.result;
  const theta = r?.trace ? r.trace.theta[Math.min(index, r.trace.theta.length - 1)] : -180;
  return (
    <div className="simple-drawing">
      <div className="simple-stage">
        {r?.trace
          ? <StaleZone stale={stale}><EngineView drawingOnly config={out!.config} trace={r.trace} index={index} sparkAngle={r.sparkAngle} diesel={r.diesel} knock={r.knock} ecu={r.ecu} rpm={r.rpm} /></StaleZone>
          : <p><Spinner /> {t('simple.first')}</p>}
        <span className="simple-slow">{t('simple.slowMotion')}</span>
        <button className="simple-play" aria-label={t(playing ? 'simple.controls.pause' : 'simple.controls.play')} onClick={() => setPlaying(!playing)}><span aria-hidden>{playing ? '❚❚' : '▶'}</span></button>
      </div>
      <p className="simple-stroke">{r && t(`simple.strokes.${strokeOf(theta)}`)}</p>
    </div>
  );
});
