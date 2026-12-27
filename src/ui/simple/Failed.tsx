import { type ButtonHTMLAttributes, type RefObject, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

/** Whether a point has taken so many seconds that the screen says it is a slow one and offers to stop it. */
export const isLong = (seconds = 0) => seconds > 4;

/** A button that goes away once it is no use. If the keyboard was on it, it goes on from `then`. */
export function PassingButton({ then, ...button }: { then: RefObject<HTMLElement | null> } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const b = ref.current;
    return () => { if (document.activeElement === b) queueMicrotask(() => then.current?.focus({ preventScroll: true })); };
  }, [then]);
  return <button ref={ref} {...button} />;
}

/**
 * In place of figures that could not be computed. `unloaded`: because the simulator did not even load,
 * which no other point changes. `quiet`: something else on the screen says it aloud.
 */
export function Failed({ onRetry, unloaded, quiet, then }: { onRetry: () => void; unloaded?: boolean; quiet?: boolean; then: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation();
  return (
    <div className="simple-failed" role={quiet ? undefined : 'alert'}>
      <p>{t(unloaded ? 'app.workerFailed' : 'simple.failed')}</p>
      <PassingButton then={then} onClick={onRetry}>↻ {t('simple.retry')}</PassingButton>
    </div>
  );
}
