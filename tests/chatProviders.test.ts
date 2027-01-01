import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { type AnthropicHistory, chatAnthropic, type ChatEvents, chatOpenRouter, offered, type OpenRouterHistory } from '../src/ui/chat/providers';
import { Reply } from '../src/ui/chat/reply';
import type { ChatContext } from '../src/ui/chat/tools';
import i18n from '../src/ui/i18n';

// The providers answer from here: nothing goes out, and no tool used simulates.
type Call = { id: string; name: string; input: unknown };
type Reply = { text?: string; calls?: Call[]; stop?: string } | Error;
const sent: { url: string; body: Record<string, any>; beta: string }[] = [];

/** A reply as Anthropic streams it. */
function streamed(r: Exclude<Reply, Error>): Response {
  const blocks = [
    ...(r.text ? [{ start: { type: 'text', text: '' }, delta: { type: 'text_delta', text: r.text } }] : []),
    ...(r.calls ?? []).map((c) => ({ start: { type: 'tool_use', id: c.id, name: c.name, input: {} }, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } })),
  ];
  const events: Record<string, unknown>[] = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    ...blocks.flatMap((b, index) => [{ type: 'content_block_start', index, content_block: b.start }, { type: 'content_block_delta', index, delta: b.delta }, { type: 'content_block_stop', index }]),
    { type: 'message_delta', delta: { stop_reason: r.stop ?? (r.calls ? 'tool_use' : 'end_turn'), stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
}
const completed = (r: Exclude<Reply, Error>) => Response.json({
  choices: [{ message: { role: 'assistant', content: r.text ?? null, ...(r.calls ? { tool_calls: r.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {}) } }],
});
function replies(list: Reply[]) {
  sent.length = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init.body)), beta: new Headers(init.headers).get('anthropic-beta') ?? '' });
    const r = list.shift()!;
    if (r instanceof Error) return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: r.message } }, { status: 400 });
    return String(url).includes('openrouter') ? completed(r) : streamed(r);
  });
}
afterEach(() => vi.unstubAllGlobals());

const ctx = (): ChatContext => {
  const ui = { presetId: 'mazda_skyactiv_20', config: cloneConfig(PRESETS.mazda_skyactiv_20), extras: { frictionScale: 1, altitude: 0 } };
  return { ui: () => ui, setUi: () => {}, evaluate: () => new Promise(() => {}), point: () => new Promise(() => {}), t: i18n.t, designs: new Map() };
};
const quiet: ChatEvents = { onText: () => {}, onTool: () => {} };
const look: Call = { id: 'a', name: 'get_engine', input: {} };
// These two wait for simulations that never come, as when they are cancelled.
const slow: Call[] = [{ id: 'b', name: 'diagnose', input: {} }, { id: 'c', name: 'diagnose', input: {} }];

/** A provider's turns on one conversation, the way the panel keeps it. */
const conversations = {
  anthropic: () => {
    const at: { h: AnthropicHistory } = { h: [] };
    return { at, turn: (q: string, ev = quiet, signal = new AbortController().signal) => chatAnthropic('k', 'claude-opus-5-6', at.h, q, ctx(), 'en', ev, (h) => { at.h = h; }, signal) };
  },
  openrouter: () => {
    const at: { h: OpenRouterHistory } = { h: [] };
    return { at, turn: (q: string, ev = quiet, signal = new AbortController().signal) => chatOpenRouter('k', 'x/y', at.h, q, ctx(), 'en', ev, (h) => { at.h = h; }, signal) };
  },
};
/** The calls of the conversation sent last, and those with an answer. */
const calls = () => {
  const messages: Record<string, any>[] = sent.at(-1)!.body.messages;
  const blocks = messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
  return {
    made: [...messages.flatMap((m) => m.tool_calls ?? []), ...blocks.filter((b) => b.type === 'tool_use')].map((x) => x.id),
    answered: [...messages, ...blocks].flatMap((x) => x.tool_call_id ?? x.tool_use_id ?? []),
  };
};

describe.each(['anthropic', 'openrouter'] as const)('a conversation with %s', (provider) => {
  it('goes on after a failure with what was asked and what the tools did', async () => {
    const { at, turn } = conversations[provider]();
    replies([{ text: 'Let me look.', calls: [look] }, new Error('dropped'), { text: 'Here it is.' }]);
    await expect(turn('What engine is this?')).rejects.toThrow('dropped');
    await turn('Go on');
    const now = JSON.stringify(sent.at(-1)!.body.messages);
    expect(now).toContain('What engine is this?');
    expect(now).toContain('compression_ratio');
    expect(now).toContain('Go on');
    expect(calls()).toEqual({ made: ['a'], answered: ['a'] });
    expect(JSON.stringify(at.h)).toContain('Here it is.');
  });

  it('a question that got no reply goes with the next one, in one message', async () => {
    const { turn } = conversations[provider]();
    replies([new Error('dropped'), { text: 'Yes.' }]);
    await expect(turn('First')).rejects.toThrow('dropped');
    await turn('Second');
    const said = sent.at(-1)!.body.messages.filter((m: { role: string }) => m.role === 'user');
    expect(said).toEqual([{ role: 'user', content: 'First\n\nSecond' }]);
  });

  it('stopped half-way through its tools, each call has an answer', async () => {
    const { turn } = conversations[provider]();
    replies([{ calls: [look, ...slow] }, { text: 'Stopped.' }]);
    const ac = new AbortController(), shown = new Map<string, string | undefined>();
    const ev: ChatEvents = { onText: () => {}, onTool: (c) => { shown.set(c.id, c.result); if (c.id === 'b' && !c.result) queueMicrotask(() => ac.abort()); } };
    await expect(turn('Diagnose it', ev, ac.signal)).rejects.toThrow();
    expect(sent).toHaveLength(1);
    expect(shown.get('b')).toContain('stopped by the user');
    await turn('What happened?');
    expect(calls()).toEqual({ made: ['a', 'b', 'c'], answered: ['a', 'b', 'c'] });
  });
});

it('a question the model declines is left out of the conversation', async () => {
  const { at, turn } = conversations.anthropic();
  replies([{ text: 'Hello.' }, { stop: 'refusal' }]);
  await turn('Hi');
  const before = at.h;
  await expect(turn('Something declined')).rejects.toThrow('refusal');
  expect(at.h).toEqual(before);
});

it('Anthropic reads from its cache what was already sent, and goes on without the reasoning of other instructions', async () => {
  const { turn } = conversations.anthropic();
  replies([{ text: 'Hello.' }]);
  await turn('Hi');
  const { body, beta } = sent[0];
  expect(body.cache_control).toEqual({ type: 'ephemeral' });
  expect(body.thinking).toEqual({ type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
  expect(beta.split(',')).toEqual(expect.arrayContaining(['thinking-binding-controls-2026-08-01', 'server-side-fallback-2026-07-01']));
  // Haiku has no fallback, and asking for it is an error.
  replies([{ text: 'Hello.' }]);
  await chatAnthropic('k', 'claude-haiku-5-5', [], 'Hi', ctx(), 'en', quiet, () => {}, new AbortController().signal);
  expect(sent[0].body.fallbacks).toBeUndefined();
  expect(sent[0].beta).not.toContain('fallback');
});

it('a model chosen before goes on as today’s of its family', () => {
  expect(['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-opus-4-8', ''].map(offered))
    .toEqual(['claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-opus-5-6']);
});

it('a reply loads no image', () => {
  const html = renderToStaticMarkup(createElement(Reply, { text: 'Look: ![the curve](https://example.com/x.png) and [this](https://example.com)' }));
  expect(html).not.toContain('<img');
  expect(html).toContain('the curve');
  expect(html).toContain('href="https://example.com"');
});
