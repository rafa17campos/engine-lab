import { useTranslation } from 'react-i18next';

/** Whether a point has taken so many seconds that the screen says it is a slow one and offers to stop it. */
export const isLong = (seconds = 0) => seconds > 4;

/** In place of figures that could not be computed. */
export function Failed({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="simple-failed" role="alert">
      <p>{t('simple.failed')}</p>
      <button onClick={onRetry}>↻ {t('simple.retry')}</button>
    </div>
  );
}
