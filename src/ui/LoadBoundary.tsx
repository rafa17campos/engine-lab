import { Component, type ComponentType, lazy, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** The file of a part of the app did not come, as opposed to the part failing once here. */
class NotCome extends Error {
  constructor(why: unknown) { super(String(why), { cause: why }); }
}

/** A part of the app that loads when it is opened. */
export const part = <P extends object>(load: () => Promise<{ default: ComponentType<P> }>) => lazy(() => load().catch((why) => { throw new NotCome(why); }));

/** In place of a part of the app that is not there. One that did not come only comes with a reload: the browser does not ask for it again. */
function Notice({ error, onClose }: { error: unknown; onClose?: () => void }) {
  const { t } = useTranslation();
  const texts = error instanceof NotCome ? ['app.partFailed', 'app.partFailedHint'] : ['app.partBroke', 'app.partBrokeHint'];
  return (
    <div className="not-loaded" role="alert">
      <p>{t(texts[0])}</p>
      <p className="hint">{t(texts[1])}</p>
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
export class LoadBoundary extends Component<{ children: ReactNode; /** What goes around the notice. */ fallback?: (notice: ReactNode) => ReactNode; onClose?: () => void }, { failed?: { error: unknown } }> {
  state: { failed?: { error: unknown } } = {};
  static getDerivedStateFromError(error: unknown) { return { failed: { error } }; }
  render() {
    const { failed } = this.state, { children, fallback = (x) => x, onClose } = this.props;
    return failed ? fallback(<Notice error={failed.error} onClose={onClose} />) : children;
  }
}
