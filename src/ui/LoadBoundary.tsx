import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** In place of a part of the app that did not come. Only a reload brings it: the browser does not ask for it again. */
export function NotLoaded({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="not-loaded" role="alert">
      <p>{t('app.partFailed')}</p>
      <p className="hint">{t('app.partFailedHint')}</p>
      <p>
        <button className="primary" onClick={() => window.location.reload()}>↻ {t('app.reload')}</button>{' '}
        {onClose && <button onClick={onClose}>{t('app.close')}</button>}
      </p>
    </div>
  );
}

/**
 * Around each part of the app that loads when it is opened. Those files go away when a new version is
 * published, and the page already open then asks for one that is no longer there: without this, React
 * takes the whole app off the screen, with whatever was being computed.
 */
export class LoadBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
