import { useState } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * A tab's explanation: its first sentence, and the rest one click away, so the tab's own
 * controls come first.
 */
export function Intro({ text }: { text: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const m = /^(.+?[.?!])\s+(.+)$/s.exec(text);
  if (!m) return <p className="note intro">{text}</p>;
  return (
    <p className="note intro">
      {m[1]}{' '}
      {open ? <>{m[2]} </> : null}
      <button className="link small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? t('app.less') : t('app.howItWorks')}</button>
    </p>
  );
}
