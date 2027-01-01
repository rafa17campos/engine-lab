// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appScreen } from './appScreen';

// How each of the parts that load when opened goes wrong: its file does not come, or it breaks once here.
const parts = vi.hoisted(() => {
  const Broken = () => { throw new Error('broken'); };
  const p = { broken: false, load: () => { if (!p.broken) throw new Error('404'); return { default: Broken }; } };
  return p;
});
vi.mock('../src/ui/chat/ChatPanel', () => parts.load());
vi.mock('../src/ui/waves/wavesTab', () => parts.load());

beforeEach(() => { localStorage.clear(); vi.resetModules(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.each([
  ['whose file does not come', false, 'could not be opened', 'Reloading fixes it'],
  ['that breaks', true, 'Something has failed', 'may bring it back'],
])('a part of the app %s', (_, broken, text, hint) => {
  beforeEach(() => { parts.broken = broken; });

  it('is replaced by a notice, and the rest goes on', async () => {
    const app = await appScreen();
    await app.click(app.button(/Assistant/));
    await app.settle();
    const chat = app.all('.chat-panel')[0];
    expect(chat.textContent).toContain(text);
    expect(chat.textContent).toContain(hint);
    await app.tab('waves');
    await app.settle();
    const panel = app.all('#tab-panel')[0];
    expect(panel.querySelector('[role=alert]')!.textContent).toContain(text);
    expect(app.button('↻ Reload the page')).toBeTruthy();
    await app.click([...chat.querySelectorAll('button')].find((b) => b.textContent === 'Close')!);
    expect(app.all('.chat-panel')).toHaveLength(0);
    await app.tab('energy');
    expect(app.all('#tab-panel [role=alert]')).toHaveLength(0);
    expect(app.all('h1')).toHaveLength(1);
  });
});
