// @vitest-environment jsdom
import { createElement, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import ChatPanel from '../src/ui/chat/ChatPanel';
import { listChats } from '../src/ui/chat/saved';
import '../src/ui/i18n';
import type { UiState } from '../src/ui/params';
import type { useSimulation } from '../src/ui/useSimulation';
import { screen } from './screen';

// The file of a calibration comes when `release` says.
const file = vi.hoisted(() => ({ held: Promise.resolve(null) as Promise<unknown> }));
vi.mock('../src/ui/calibrationCache', async (original) => ({ ...(await original<object>()), loadCalibration: () => file.held }));
let release: () => void;
const calibration = { boosts: [], cells: [], ecu: { ...PRESETS.mazda_skyactiv_20.ecu!, revLimit: 4321 } };

// The model's replies, one a call (OpenRouter's are plain JSON). 'hang': it is still thinking.
type Reply = { text?: string; calls?: Record<string, Record<string, unknown>> } | 'hang';
let replies: Reply[] = [];
const sent: { messages: { role: string; content: string }[] }[] = [];
beforeEach(() => {
  localStorage.clear();
  for (const [k, v] of Object.entries({ provider: 'openrouter', 'key.openrouter': 'k', 'model.openrouter': 'x/y' })) localStorage.setItem(`engine-lab-chat.${k}`, v);
  sent.length = 0;
  file.held = new Promise((r) => { release = () => r(calibration); });
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url.endsWith('/models')) return Promise.resolve(Response.json({ data: [] }));
    sent.push(JSON.parse(String(init!.body)));
    const r = replies.shift()!;
    if (r === 'hang') return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))));
    const tool_calls = Object.entries(r.calls ?? {}).map(([name, input]) => ({ id: name, type: 'function', function: { name, arguments: JSON.stringify(input) } }));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: r.text ?? null, tool_calls } }] }));
  });
});
afterEach(() => vi.unstubAllGlobals());

const engine = (id: string): UiState => ({ presetId: id, config: cloneConfig(PRESETS[id]), extras: { frictionScale: 1, altitude: 0 } });
const sim = { chat: { run: () => {}, cancel: () => {} } } as unknown as ReturnType<typeof useSimulation>;
/** The app around the panel, as far as the chat sees it: the engine, and the panel that closes. */
async function app() {
  const now = {} as { ui: UiState; load: (id: string) => void; open: (o: boolean) => void };
  function App() {
    const [ui, setUi] = useState(() => engine('mazda_skyactiv_20'));
    const [open, setOpen] = useState(true);
    Object.assign(now, { ui, open: setOpen });
    return createElement('div', null,
      createElement('button', { onClick: () => setUi(engine('yamaha_sr500')) }, 'another engine'),
      createElement('button', { onClick: () => setOpen(true) }, 'open the chat'),
      open && createElement(ChatPanel, { sim, ui, setUi, onPlace: setUi, onClose: () => setOpen(false) }));
  }
  const page = await screen(createElement(App));
  return {
    page, now,
    ask: async (q: string, ...r: Reply[]) => {
      replies = r;
      await page.type(page.all<HTMLTextAreaElement>('textarea')[0], q);
      await page.click(page.button('Send'));
      await page.settle();
    },
  };
}

it.each([['stopped', /Stop$/], ['closed', 'Close']] as const)('a chat %s changes nothing more, whatever its tool was waiting for', async (_, button) => {
  const { page, now, ask } = await app();
  await ask('Calibrate it', { calls: { apply_calibration: { goal: 'power' } } }, { text: 'Done.' });
  await page.click(page.button(button));
  await page.click(page.button('another engine'));
  const chosen = now.ui;
  release();
  await page.settle();
  expect(now.ui).toBe(chosen);
  expect(now.ui.presetId).toBe('yamaha_sr500');
});

it('with its engine still there, it does', async () => {
  const { page, now, ask } = await app();
  await ask('Calibrate it', { calls: { apply_calibration: { goal: 'power' } } }, { text: 'Done.' });
  release();
  await page.settle();
  expect(now.ui.config.ecu!.revLimit).toBe(4321);
  expect(page.text()).toContain('Done.');
});

it('a calibration looked up for an engine is not put in the one loaded meanwhile', async () => {
  const { page, now, ask } = await app();
  await ask('Calibrate it', { calls: { apply_calibration: { goal: 'power' } } }, { text: 'I see.' });
  await page.click(page.button('another engine'));
  const chosen = now.ui;
  release();
  await page.settle();
  expect(now.ui).toBe(chosen);
  expect(sent.at(-1)!.messages.at(-1)!.content).toContain('changed the engine');
});

const turn: Reply[] = [{ text: 'Lowering it.', calls: { set_parameters: { changes: [{ key: 'compressionRatio', value: 9 }] } } }, 'hang'];
it.each([
  ['a new chat', async (p: Awaited<ReturnType<typeof screen>>) => { await p.click(p.button('New chat')); }],
  ['another conversation', async (p) => { await p.click(p.all('.chat-past-open').find((x) => x.textContent!.includes('Hello'))!); }],
  ['the panel closed', async (p) => { await p.click(p.button('Close')); }],
  ['the page loaded again', async () => {}],
] as [string, (p: Awaited<ReturnType<typeof screen>>) => Promise<void>][])('a turn left half-way is kept: %s', async (_, leave) => {
  const { page, ask } = await app();
  await ask('Hello', { text: 'Hi.' });
  await page.click(page.button('New chat'));
  // The list stays open while the turn goes on.
  await page.click(page.button(/🕘/));
  await ask('Lower the compression', ...turn);
  await leave(page);
  await page.settle();
  const saved = listChats();
  expect(saved.map((c) => c.title).sort()).toEqual(['Hello', 'Lower the compression']);
  const it = saved.find((c) => c.title.startsWith('Lower'))!;
  expect(it.items.map((x) => x.kind)).toEqual(['user', 'assistant', 'tool']);
  expect(JSON.stringify(it.history.openrouter)).toContain('applied');
  // The other one is as it was.
  expect(saved.find((c) => c.title === 'Hello')!.history.openrouter).toHaveLength(2);
});

it('the question is kept from the moment it is asked', async () => {
  const { ask } = await app();
  await ask('Anyone there?', 'hang');
  expect(listChats().map((c) => c.title)).toEqual(['Anyone there?']);
});

it('a conversation deleted while it goes on does not come back', async () => {
  const { page, ask } = await app();
  await ask('Hello', { text: 'Hi.' });
  await page.click(page.button(/🕘/));
  await ask('And now?', 'hang');
  await page.click(page.button('Delete conversation'));
  await page.settle();
  expect(listChats()).toEqual([]);
});

it('the one on the screen, chosen from the list, goes on', async () => {
  const { page, ask } = await app();
  await ask('Hello', { text: 'Hi.' });
  await page.click(page.button(/🕘/));
  await ask('And now?', { text: 'Now too.' });
  await page.click(page.all('.chat-past-open')[0]);
  expect(page.text()).toContain('Now too.');
});

it('a reply with nothing in it says so, and the conversation goes on', async () => {
  const { page, ask } = await app();
  await ask('Hello', {});
  expect(page.text()).toContain('without saying anything');
  await ask('Hello?', { text: 'Yes.' });
  expect(sent.at(-1)!.messages.slice(1)).toEqual([{ role: 'user', content: 'Hello\n\nHello?' }]);
  expect(page.text()).toContain('Yes.');
});

it('a change meant for an engine the user has replaced is not made on the new one', async () => {
  const { page, now, ask } = await app();
  // The engine is another by the time the model answers.
  const answered = vi.mocked(fetch), swap = () => page.button('another engine').click();
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => { if (sent.length === 0 && !url.endsWith('/models')) swap(); return answered(url, init); });
  await ask('Lower the compression', { calls: { set_parameters: { changes: [{ key: 'compressionRatio', value: 7 }] } } }, { text: 'I see.' });
  expect(now.ui.presetId).toBe('yamaha_sr500');
  expect(now.ui.config.cylinders.compressionRatio).toBe(PRESETS.yamaha_sr500.cylinders.compressionRatio);
  expect(sent.at(-1)!.messages.at(-1)!.content).toContain('changed the engine');
});

it('a conversation saved with an empty reply opens without it, and goes on', async () => {
  localStorage.setItem('engine-lab-chat.conversations', JSON.stringify([{
    id: 'old', title: 'Hello', updated: Date.now(), designs: [], items: [{ kind: 'user', text: 'Hello' }, { kind: 'assistant', text: ' ' }],
    history: { provider: 'openrouter', anthropic: [], openrouter: [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: '' }] },
  }]));
  localStorage.setItem('engine-lab-chat.current', 'old');
  const { page, ask } = await app();
  expect(page.all('.chat-msg').map((x) => x.textContent)).toEqual(['Hello']);
  await ask('Hello?', { text: 'Yes.' });
  expect(sent.at(-1)!.messages.slice(1)).toEqual([{ role: 'user', content: 'Hello\n\nHello?' }]);
});

it('a conversation that another tab has gone on with is saved apart, once', async () => {
  const { ask } = await app();
  await ask('Hello', { text: 'Hi.' });
  const KEY = 'engine-lab-chat.conversations', [theirs] = listChats();
  localStorage.setItem(KEY, JSON.stringify([{ ...theirs, rev: 'theirs', title: 'The other tab' }]));
  await ask('And now?', { text: 'Now too.' });
  await ask('And then?', { text: 'Then too.' });
  expect(listChats().map((c) => [c.title, c.items.length])).toEqual([['Hello', 6], ['The other tab', 2]]);
  expect(localStorage.getItem('engine-lab-chat.current')).toBe(listChats()[0].id);
});

/** What the chat shows, one line a message: a tool by the sign of how it went. */
const shown = (page: Awaited<ReturnType<typeof screen>>) => page.all('.chat-log > *').map((x) => (x.matches('details') ? x.querySelector('summary')!.textContent!.slice(0, 1) : x.textContent));

it('a turn stopped leaves on the screen what it had said and done, and there it is when the panel opens again', async () => {
  const { page, ask } = await app();
  await ask('Lower the compression', ...turn);
  expect(shown(page)).toEqual(['Lower the compression', 'Lowering it.', '✓', 'Working…']);
  await page.click(page.button(/Stop$/));
  await page.settle();
  const left = ['Lower the compression', 'Lowering it.', '✓'];
  expect(shown(page)).toEqual(left);
  page.button('Send');
  await page.click(page.button('Close'));
  expect(page.all('.chat-log')).toEqual([]);
  await page.click(page.button('open the chat'));
  expect(shown(page)).toEqual(left);
  await ask('Go on', { text: 'Done.' });
  expect(shown(page)).toEqual([...left, 'Go on', 'Done.']);
});

it('a tool stopped while it waited says so', async () => {
  const { page, ask } = await app();
  await ask('Calibrate it', { calls: { apply_calibration: { goal: 'power' } } }, { text: 'Done.' });
  expect(shown(page)).toEqual(['Calibrate it', '⏳', 'Working…']);
  await page.click(page.button(/Stop$/));
  await page.settle();
  expect(shown(page)).toEqual(['Calibrate it', '⚠']);
  expect(page.text()).toContain('stopped by the user');
});

it('a turn left for a new chat ends without taking the one that follows for ended', async () => {
  const { page, ask } = await app();
  await ask('Hello', 'hang');
  await page.click(page.button('New chat'));
  await page.settle();
  expect(shown(page)).not.toContain('Working…');
  await ask('And now?', 'hang');
  await page.settle();
  expect(shown(page)).toEqual(['And now?', 'Working…']);
  page.button(/Stop$/);
});
