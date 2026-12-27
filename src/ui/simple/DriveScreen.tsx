import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { EngineConfig } from '../../core/config';
import type { Vehicle } from '../../core/drive';
import { LivePanel } from '../live/livePanel';
import { useLiveSound } from '../live/soundPoints';
import type { UiState } from '../params';
import { LearnProgress } from '../progress';
import type { useRoad } from '../roadTab';
import { Spinner } from '../stale';
import { driveStatus, type Wheel } from './drive';
import { SIMPLE_ENGINES } from './engines';
import { EXPERIMENTS } from './experiments';
import { PassingButton } from './Failed';
import type { SimpleModeState } from './useSimpleMode';

/** What driving needs of the app. */
export interface Driving {
  road: ReturnType<typeof useRoad>;
  /** The engine to drive, which may be the one on screen without its experiment. */
  config: EngineConfig;
  vehicle: Vehicle;
  onAudible: (on: boolean) => void;
}

/**
 * The engine on screen in a car, driven in real time: the complete mode's panel with only what is needed.
 * The pedals are let go and the sound stops as it leaves the page.
 */
export function DriveScreen({ ui, simple, driving: { road, config, vehicle, onAudible }, failed, wheel }: { ui: UiState; simple: SimpleModeState; driving: Driving; /** It could not be learned. */ failed: boolean; wheel: Wheel }) {
  const { t } = useTranslation();
  const title = useRef<HTMLHeadingElement>(null);
  // The button pressed is gone with its screen.
  useEffect(() => { window.scrollTo(0, 0); title.current?.focus({ preventScroll: true }); }, []);
  const experiment = simple.experiment ? simple.state.applied!.id : null;
  const status = driveStatus({ map: road.map, key: road.mapKeyNow, checked: road.checked, learning: road.learning, ui, wheel, experiment, own: simple.own });
  const map = status === 'ready' ? road.map : null;
  const sound = useLiveSound(road.soundPool, config, map);
  const x = experiment ? EXPERIMENTS[ui.presetId]?.find((e) => e.id === experiment) : undefined;
  const change = x?.change ? t(`simple.experiments.items.${x.text ?? x.id}.title`) : null;
  const name = SIMPLE_ENGINES.some((e) => e.id === ui.presetId) ? t(`simple.cards.${ui.presetId}.name`) : t(`presets.${ui.presetId}`).split(' · ')[0];
  // Where the change makes no difference, there is no point in minutes of learning: driving without it goes first.
  const first = status === 'changed' && !!x?.nothing;
  const without = <PassingButton then={title} className={first ? 'primary' : undefined} onClick={() => simple.drive('before')}>{t('simple.drive.dropChange')}</PassingButton>;
  return (
    <main className="simple-drive">
      <h2 ref={title} tabIndex={-1}>{t(simple.own ? 'simple.drive.titleOwn' : 'simple.drive.title', { name })}</h2>
      {change && status !== 'changed' && <p>{t(wheel === 'before' ? 'simple.drive.without' : 'simple.drive.with', { change })}</p>}
      <p className="note">{t('simple.drive.quick')}</p>
      {map ? <LivePanel plain engine={config} map={map} vehicle={vehicle} sound={sound} presetId={ui.presetId} onAudible={onAudible} />
        : status === 'checking' ? <p className="simple-learn" role="status"><Spinner /> {t('simple.drive.checking')}</p>
        : status === 'learning' || status === 'learningOther' ? (
          <section className="simple-learn card">
            <h3>{t(`simple.drive.${status}`)}</h3>
            {road.progress && <LearnProgress {...road.progress} />}
            <p>{t(status === 'learning' ? 'simple.drive.meanwhile' : 'simple.drive.learningOtherText', { button: t('simple.drive.leaveLong') })}</p>
            <div className="simple-actions">
              <PassingButton then={title} onClick={road.cancelLearn}>{t(status === 'learning' ? 'simple.stop' : 'simple.drive.stopOther')}</PassingButton>
              {change && wheel === 'asIs' && without}
            </div>
          </section>
        ) : (
          <section className="simple-learn card">
            <h3>{t(`simple.drive.${status}`, { change })}</h3>
            <p>{t('simple.drive.learnText')}</p>
            {failed && <p className="warn-text" role="alert">{t('simple.drive.learnFailed')}</p>}
            <div className="simple-actions">
              {first && without}
              <PassingButton then={title} className={first ? undefined : 'primary'} onClick={road.learn}>{t('simple.drive.learn')}</PassingButton>
              {status === 'changed' && !first && without}
            </div>
          </section>
        )}
    </main>
  );
}
