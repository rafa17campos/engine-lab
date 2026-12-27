import { memo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { originalEngine } from '../originalEngine';
import type { UiState } from '../params';
import { SIMPLE_ENGINES } from './engines';
import { sameEngine } from './simpleState';

/** The engines to choose from, and those of the visitor's own. On a phone, a strip to slide. */
export const EngineCards = memo(function EngineCards({ current, own, open, onPick, onPickOwn }: {
  /** The card on screen; null when it is one of the visitor's own. */
  current: string | null;
  own: UiState[];
  open: number | null;
  onPick: (id: string) => void;
  onPickOwn: (i: number) => void;
}) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  // The card chosen in view, moving the strip and not the page.
  useEffect(() => {
    const box = strip.current, card = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (box && card) box.scrollLeft = card.offsetLeft - box.offsetLeft - (box.clientWidth - card.clientWidth) / 2;
  }, [current, open]);
  return (
    <div className="simple-cards" role="group" aria-label={t('simple.cards.label')} ref={strip}>
      {own.map((s, i) => (
        <button key={`own-${i}`} className="simple-card own" aria-pressed={open === i} onClick={() => open !== i && onPickOwn(i)}>
          <b><span aria-hidden>🔧</span> {t('simple.cards.own')}</b>
          <span>{t(`presets.${s.presetId}`).split(' · ')[0]}</span>
          <small>{t(sameEngine(s, originalEngine(s.presetId)) ? 'simple.cards.ownPicked' : 'simple.cards.ownChanged')}. {t('simple.cards.ownNote')}</small>
        </button>
      ))}
      {SIMPLE_ENGINES.map((e) => (
        <button key={e.id} className="simple-card" aria-pressed={current === e.id} onClick={() => current !== e.id && onPick(e.id)}>
          <b><span aria-hidden>{e.icon}</span> {t(`simple.cards.${e.id}.name`)}</b>
          <span>{t(`simple.cards.${e.id}.what`)}</span>
          <small>{t(`simple.cards.${e.id}.why`)}</small>
        </button>
      ))}
    </div>
  );
});
