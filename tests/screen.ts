import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

/** What is drawn on a page (jsdom: files that use it start with `// @vitest-environment jsdom`), and the user's hand on it. */
export async function screen(node: ReactNode) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  const draw = (n: ReactNode) => act(async () => root.render(n));
  await draw(node);
  const all = <T extends Element = HTMLElement>(selector: string) => [...el.querySelectorAll<T>(selector)];
  const button = (name: string | RegExp) => {
    const b = all<HTMLButtonElement>('button').find((x) => [x.textContent, x.getAttribute('aria-label')].some((s) => (typeof name === 'string' ? s?.trim() === name : name.test(s ?? ''))));
    if (!b) throw new Error(`no button ${name}: ${all('button').map((x) => x.textContent).join(' | ')}`);
    return b;
  };
  return {
    el, draw, all, button,
    text: () => el.textContent ?? '',
    click: (b: HTMLElement) => act(async () => b.click()),
    /** What is typed into a field, before leaving it. */
    type: (field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => act(async () => {
      const proto = Object.getPrototypeOf(field) as object;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    }),
    key: (on: Element, key: string, more: KeyboardEventInit = {}) => act(async () => { on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })); }),
    /** Lets what is under way (promises, timers of 0) end. */
    settle: () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r)); }),
    close: () => act(async () => { root.unmount(); el.remove(); }),
  };
}
