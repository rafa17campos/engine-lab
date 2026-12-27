import { useEffect, useRef, useState } from 'react';

/** What it uses of `window.history`. */
export type Entries = Pick<History, 'state' | 'scrollRestoration' | 'pushState' | 'back'>;

const MARK = 'engine-lab-drive';

/**
 * A screen that the browser's or the phone's Back button closes, instead of leaving the page. It has an
 * entry of the history while it is open, one however many times it is told so, and none once closed:
 * going back to the one before takes a moment, and what is asked for meanwhile waits for it.
 */
export function backButton(entries: Entries, close: () => void) {
  let open = false, leaving = false;
  const settle = () => {
    if (leaving) return;
    const there = !!entries.state?.[MARK];
    if (open && !there) {
      // The page puts itself back where it was: not the browser as well.
      entries.scrollRestoration = 'manual';
      entries.pushState({ ...entries.state, [MARK]: true }, '');
    } else if (!open && there) {
      leaving = true;
      entries.back();
    }
  };
  return {
    /** Whether the screen is open. Closed on an entry of its own (the page reloaded there, or Forward), it leaves it. */
    set(now: boolean) { open = now; settle(); },
    /** The browser is at another entry. */
    moved() {
      if (leaving) leaving = false;
      else if (open && !entries.state?.[MARK]) { open = false; close(); }
      settle();
      // Not before the browser is done with this move, or it would scroll the page after all.
      setTimeout(() => { if (!open && !leaving) entries.scrollRestoration = 'auto'; }, 100);
    },
  };
}

/** Has the Back button close what is `open`. */
export function useBackButton(open: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  const [button] = useState(() => backButton(window.history, () => latest.current()));
  useEffect(() => {
    window.addEventListener('popstate', button.moved);
    return () => window.removeEventListener('popstate', button.moved);
  }, [button]);
  useEffect(() => button.set(open), [button, open]);
}
