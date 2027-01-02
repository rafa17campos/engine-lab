import { memo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { SIMPLE_ENGINES } from './engines';
import type { OwnEngine, Removed } from './simpleState';

const UNDO = '.simple-removed button';

/** The engines to choose from, and those of the visitor's own. On a phone, a strip to slide. */
export const EngineCards = memo(function EngineCards({ current, own, open, unsaved, removed, onPick, onPickOwn, onRemove, onUndo }: {
  /** The card on screen; null when it is one of the visitor's own. */
  current: string | null;
  own: OwnEngine[];
  open: number | null;
  /** Those the browser could not save, by their id. */
  unsaved: number[];
  /** The last one removed: its place offers to undo it. */
  removed: Removed | null;
  onPick: (id: string) => void;
  onPickOwn: (id: number) => void;
  onRemove: (id: number) => void;
  onUndo: () => void;
}) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  // Removing a card and undoing it each take away the button pressed: the keyboard goes on from the other.
  const next = useRef<string | null>(null);
  // The card chosen in view (or the undo, right after removing the one on screen), moving the strip and not the page.
  useEffect(() => {
    const box = strip.current, card = box?.querySelector<HTMLElement>(next.current === UNDO ? '.simple-removed' : '[aria-pressed="true"]');
    if (!box || !card) return;
    const b = box.getBoundingClientRect(), c = card.getBoundingClientRect();
    box.scrollLeft += c.left - b.left - (b.width - c.width) / 2;
  }, [current, open]);
  useEffect(() => {
    if (next.current) strip.current?.querySelector<HTMLElement>(next.current)?.focus({ preventScroll: true });
    next.current = null;
  }, [removed]);
  const name = (o: OwnEngine) => t(`presets.${o.engine.presetId}`).split(' · ')[0];
  const mine = own.map((o) => (
    <div key={o.id} className="simple-own">
      <button className="simple-card own" data-own={o.id} aria-pressed={open === o.id} onClick={() => open !== o.id && onPickOwn(o.id)}>
        <b><span aria-hidden>🔧</span> {t('simple.cards.own')}</b>
        <span>{name(o)}</span>
        <small>{t(o.stock ? 'simple.cards.ownPicked' : o.old ? 'simple.cards.ownOld' : 'simple.cards.ownChanged')}. {o.ecuLost && `${t('simple.cards.ownEcuLost')} `}{t(unsaved.includes(o.id) ? 'simple.cards.ownNotKept' : 'simple.cards.ownNote')}</small>
      </button>
      <button className="simple-remove" aria-label={t('simple.cards.remove', { name: name(o) })} title={t('simple.cards.remove', { name: name(o) })}
        onClick={() => { next.current = UNDO; onRemove(o.id); }}><span aria-hidden>✕</span></button>
    </div>
  ));
  if (removed) mine.splice(removed.at, 0, (
    <div key="removed" className="simple-card simple-removed">
      <span role="status">{t('simple.cards.removed', { name: name(removed.entry) })}</span>
      <button aria-label={t('simple.cards.undoName', { name: name(removed.entry) })} onClick={() => { next.current = `[data-own="${removed.entry.id}"]`; onUndo(); }}>↺ {t('simple.cards.undo')}</button>
    </div>
  ));
  return (
    <div className="simple-cards" role="group" aria-label={t('simple.cards.label')} ref={strip}>
      {mine}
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
