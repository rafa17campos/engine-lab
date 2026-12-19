import { ReactNode, useEffect, useState } from 'react';

/**
 * `flag`, but only once it has stayed true for `delay` ms, so results that
 * arrive quickly never flash a "computing" state. Turns off immediately.
 */
export function useDelayedFlag(flag: boolean, delay = 250): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!flag) { setShown(false); return; }
    const h = setTimeout(() => setShown(true), delay);
    return () => clearTimeout(h);
  }, [flag, delay]);
  return flag && shown;
}

export function Spinner() {
  return <span className="spinner" aria-hidden />;
}

/** "⟳ Computing… · values from the previous result" */
export function StaleBadge({ title, detail }: { title: string; detail?: string }) {
  return (
    <span className="stale-badge">
      <Spinner />
      <b>{title}</b>
      {detail && <span className="stale-detail">{detail}</span>}
    </span>
  );
}

/**
 * Wraps content that shows the last finished result. While a newer result is
 * being computed the content is dimmed and desaturated (so old verdicts do not
 * read as current) and a badge floats over it. Nothing changes size, so the
 * layout never jumps. `sticky` keeps the badge at the top of the viewport for
 * tall content such as the charts.
 */
export function StaleZone({ stale, badge, sticky, className, children }: { stale: boolean; badge?: ReactNode; sticky?: boolean; className?: string; children: ReactNode }) {
  return (
    <div className={`stale-zone${stale ? ' stale' : ''}${sticky ? ' sticky' : ''}${className ? ` ${className}` : ''}`} aria-busy={stale || undefined}>
      {badge && <div className="stale-anchor" aria-hidden>{badge}</div>}
      <div className="stale-content">{children}</div>
    </div>
  );
}
