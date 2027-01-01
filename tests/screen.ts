import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach } from 'vitest';

// One left on would go on drawing its frames in the tests that follow.
const open: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of open.splice(0)) await close(); });

/** What is drawn on a page (jsdom: files that use it start with `// @vitest-environment jsdom`), and the user's hand on it. */
export async function screen(node: ReactNode) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  const draw = (n: ReactNode) => act(async () => root.render(n));
  open.push(() => act(async () => { root.unmount(); el.remove(); }));
  await draw(node);
  const all = <T extends Element = HTMLElement>(selector: string) => [...el.querySelectorAll<T>(selector)];
  const button = (name: string | RegExp) => {
    const b = all<HTMLButtonElement>('button').find((x) => [x.textContent, x.getAttribute('aria-label')].some((s) => (typeof name === 'string' ? s?.trim() === name : name.test(s ?? ''))));
    if (!b) throw new Error(`no button ${name}: ${all('button').map((x) => x.textContent).join(' | ')}`);
    return b;
  };
  /** What is typed into a field, before leaving it. */
  const typed = (field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => act(async () => {
    const proto = Object.getPrototypeOf(field) as object;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
  return {
    el, draw, all, button,
    text: () => el.textContent ?? '',
    click: (b: HTMLElement) => act(async () => b.click()),
    type: typed,
    /** The same, with the focus in it, as a visitor types. */
    typeIn: async (field: HTMLInputElement, value: string) => { await act(async () => field.focus()); await typed(field, value); },
    fire: (on: Element, event: string) => act(async () => { on.dispatchEvent(new Event(event, { bubbles: true })); }),
    key: (on: Element, key: string, more: KeyboardEventInit = {}) => act(async () => { on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })); }),
    /** Lets what is under way (promises, timers of 0) end. */
    settle: () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r)); }),
  };
}
