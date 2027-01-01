import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { type AnthropicHistory, chatAnthropic, type ChatEvents, chatOpenRouter, cleanAnthropic, cleanOpenRouter, offered, type OpenRouterHistory } from '../src/ui/chat/providers';
import { Reply } from '../src/ui/chat/reply';
import type { ChatContext } from '../src/ui/chat/tools';
import i18n from '../src/ui/i18n';

// The providers answer from here: nothing goes out, and no tool used simulates.
type Call = { id: string; name: string; input: unknown };
type Reply = {
  text?: string; calls?: Call[]; stop?: string;
  /** Whole blocks, as Anthropic's come: instead of the text and the calls. */
  blocks?: Record<string, any>[];
  /** The reasoning OpenRouter gives with a reply, and the failure of the one who was giving it. */
  reasoning?: unknown; error?: { message: string };
} | Error;
const sent: { url: string; body: Record<string, any>; beta: string }[] = [];

/** A reply as Anthropic streams it. */
function streamed(r: Exclude<Reply, Error>): Response {
  const blocks: Record<string, any>[] = r.blocks ?? [...(r.text ? [{ type: 'text', text: r.text }] : []), ...(r.calls ?? []).map((c) => ({ type: 'tool_use', ...c }))];
  const parts = blocks.map((b) => (b.type === 'text' ? { start: { ...b, text: '' }, deltas: [{ type: 'text_delta', text: b.text }] }
    : b.type === 'tool_use' ? { start: { ...b, input: {} }, deltas: [{ type: 'input_json_delta', partial_json: JSON.stringify(b.input) }] }
    : b.type === 'thinking' ? { start: { ...b, thinking: '', signature: '' }, deltas: [{ type: 'thinking_delta', thinking: b.thinking }, { type: 'signature_delta', signature: b.signature }] }
    : { start: b, deltas: [] }));
  const events: Record<string, unknown>[] = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    ...parts.flatMap((b, index) => [{ type: 'content_block_start', index, content_block: b.start }, ...b.deltas.map((delta) => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index }]),
    { type: 'message_delta', delta: { stop_reason: r.stop ?? (r.calls ? 'tool_use' : 'end_turn'), stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
}
const completed = (r: Exclude<Reply, Error>) => Response.json({
  choices: [{ ...(r.error ? { error: r.error } : {}), finish_reason: r.stop ?? (r.calls ? 'tool_calls' : 'stop'), message: { role: 'assistant', content: r.text ?? null, ...(r.reasoning ? { reasoning_details: r.reasoning } : {}), ...(r.calls ? { tool_calls: r.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {}) } }],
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
  return { ui: () => ui, setUi: () => {}, place: () => {}, evaluate: () => new Promise(() => {}), point: () => new Promise(() => {}), t: i18n.t, designs: new Map() };
};
const quiet: ChatEvents = { onText: () => {}, onTool: () => {} };
const look: Call = { id: 'a', name: 'get_engine', input: {} };
const lower: Call = { id: 'd', name: 'set_parameters', input: { changes: [{ key: 'compressionRatio', value: 9 }] } };
// These two wait for simulations that never come, as when they are cancelled.
const slow: Call[] = [{ id: 'b', name: 'diagnose', input: {} }, { id: 'c', name: 'diagnose', input: {} }];

/** A provider's turns on one conversation, the way the panel keeps it. */
const conversations = {
  anthropic: () => {
    const at: { h: AnthropicHistory; model: string } = { h: [], model: 'claude-opus-5-6' };
    return { at, turn: (q: string, ev = quiet, signal = new AbortController().signal) => chatAnthropic('k', at.model, at.h, q, ctx(), 'en', ev, (h) => { at.h = h; }, signal) };
  },
  openrouter: () => {
    const at: { h: OpenRouterHistory; model: string } = { h: [], model: 'x/y' };
    return { at, turn: (q: string, ev = quiet, signal = new AbortController().signal) => chatOpenRouter('k', at.model, at.h, q, ctx(), 'en', ev, (h) => { at.h = h; }, signal) };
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

describe.each([['anthropic', 'max_tokens', 'refusal'], ['openrouter', 'length', 'content_filter']] as const)('a conversation with %s', (provider, cut, declined) => {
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

  it('a reply with nothing in it is not kept', async () => {
    const { turn } = conversations[provider]();
    for (const nothing of [{}, { text: ' \n' }]) {
      replies([nothing, { text: 'Yes.' }]);
      await expect(turn('First')).rejects.toThrow('empty');
      expect(sent).toHaveLength(1);
    }
    await turn('Second');
    expect(sent.at(-1)!.body.messages.filter((m: { role: string }) => m.role !== 'system')).toEqual([{ role: 'user', content: 'First\n\nFirst\n\nSecond' }]);
  });

  it('calls of a reply cut off by its length do not run', async () => {
    const { at, turn } = conversations[provider]();
    const ran: string[] = [];
    replies([{ calls: [look], stop: cut }]);
    await expect(turn('Look', { ...quiet, onTool: (c) => ran.push(c.id) })).rejects.toThrow('max_tokens');
    expect(ran).toEqual([]);
    expect(at.h).toHaveLength(1);
  });

  it('declined after its tools changed the engine, the question goes and what they did stays', async () => {
    const { at, turn } = conversations[provider]();
    const before = [...at.h];
    replies([{ calls: [look] }, { stop: declined }]);
    await expect(turn('Something declined')).rejects.toThrow('refusal');
    expect(at.h).toEqual(before);
    replies([{ calls: [look, lower, { ...lower, id: 'e', input: { changes: 9 } }] }, { stop: declined }, { text: 'Undone.' }]);
    await expect(turn('Something declined')).rejects.toThrow('refusal');
    await turn('Undo that');
    const now = JSON.stringify(sent.at(-1)!.body.messages.filter((m: { role: string }) => m.role !== 'system'));
    expect(now).not.toContain('Something declined');
    // What was only looked at, or failed, changed nothing.
    expect(now.match(/set_parameters|get_engine/g)).toEqual(['set_parameters']);
    expect(now).toContain('compressionRatio');
    expect(now).toContain('Undo that');
  });
});

describe('when another Claude goes on from where a classifier stopped the first', () => {
  const fallback = { type: 'fallback', from: { model: 'claude-opus-5-6' }, to: { model: 'claude-opus-4-8' } };
  const thought = (signature: string) => ({ type: 'thinking', thinking: '', signature });
  const before = [thought('one'), { type: 'redacted_thinking', data: 'x' }, { type: 'text', text: 'Lowering it.' }, { type: 'tool_use', ...lower }];

  it('the calls of the first do not run nor go back, with its reasoning', async () => {
    const { turn } = conversations.anthropic();
    const ran: string[] = [];
    replies([{ blocks: [...before, fallback, thought('two'), { type: 'text', text: 'I will leave it.' }], stop: 'end_turn' }, { text: 'Yes.' }]);
    await turn('Lower it', { ...quiet, onTool: (c) => ran.push(c.id) });
    expect(ran).toEqual([]);
    await turn('Sure?');
    expect(sent[1].body.messages[1].content).toEqual([{ type: 'text', text: 'Lowering it.' }, fallback, thought('two'), { type: 'text', text: 'I will leave it.' }].map((b) => expect.objectContaining(b)));
  });

  it('those of the second do', async () => {
    const { turn } = conversations.anthropic();
    const ran = new Set<string>();
    replies([{ blocks: [...before, fallback, { type: 'tool_use', ...look }], stop: 'tool_use' }, { text: 'Here it is.' }]);
    await turn('Lower it', { ...quiet, onTool: (c) => ran.add(c.id) });
    expect([...ran]).toEqual(['a']);
    expect(calls()).toEqual({ made: ['a'], answered: ['a'] });
  });

  it('Haiku takes the conversation up', async () => {
    const { at, turn } = conversations.anthropic();
    replies([{ blocks: [fallback, { type: 'text', text: 'Hello.' }] }, { text: 'Yes.' }]);
    await turn('Hi');
    at.model = 'claude-haiku-5-5';
    await turn('Go on');
    expect(JSON.stringify(sent[1].body.messages)).toContain('"fallback"');
    expect(sent[1].beta).toContain('server-side-fallback-2026-07-01');
    expect(sent[1].body.fallbacks).toBeUndefined();
  });
});

it('what Claude says between its tools is shown, and goes back as it came', async () => {
  const { turn } = conversations.anthropic();
  const note = { type: 'thinking', thinking: 'Reading the engine first.', signature: 's' };
  let shown = '';
  replies([{ blocks: [note, { type: 'tool_use', ...look }], stop: 'tool_use' }, { text: 'Here it is.' }]);
  await turn('What is it?', { ...quiet, onText: (d) => { shown += d; } });
  expect(shown).toBe('Reading the engine first.\n\nHere it is.');
  expect(sent[1].body.messages[1].content[0]).toEqual(note);
});

it('the reasoning of a model of OpenRouter goes back as it came', async () => {
  const { turn } = conversations.openrouter();
  const reasoning = [{ type: 'reasoning.encrypted', data: 'abc', id: 'r1', format: 'x', index: 0 }];
  replies([{ calls: [look], reasoning }, { text: 'Here.', reasoning }, { text: 'Yes.' }]);
  await turn('What is it?');
  expect(sent[1].body.messages.at(-2).reasoning_details).toEqual(reasoning);
  await turn('Sure?');
  expect(sent[2].body.messages.at(-2)).toEqual({ role: 'assistant', content: 'Here.', reasoning_details: reasoning });
});

it('and only to that model', async () => {
  const { at, turn } = conversations.openrouter();
  const of = (i: number) => sent[i].body.messages.filter((m: { role: string }) => m.role === 'assistant').map((m: { reasoning_details?: unknown }) => m.reasoning_details);
  replies([{ text: 'Here.', reasoning: ['one'] }, { text: 'Yes.', reasoning: ['two'] }, { text: 'Sure.' }]);
  await turn('What is it?');
  at.model = 'z/w';
  await turn('Sure?');
  at.model = 'x/y';
  await turn('And now?');
  expect([of(1), of(2)]).toEqual([[undefined], [['one'], undefined]]);
  for (const m of sent.at(-1)!.body.messages) expect(m).not.toHaveProperty('reasoning_of');
  // Nobody knows whose it was in what an earlier version saved.
  at.h = [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.', reasoning_details: ['?'] }];
  replies([{ text: 'Yes.' }]);
  await turn('Sure?');
  expect(of(0)).toEqual([undefined]);
});

it.each([{ stop: 'error' }, { error: { message: 'overloaded' } }, { stop: 'error', error: { message: 'overloaded' } }])('a reply of OpenRouter that fails half-way is a failure: %j', async (failure) => {
  const { at, turn } = conversations.openrouter();
  const ran: string[] = [];
  let shown = '';
  for (const r of [{ calls: [lower] }, { text: 'The engine is a' }]) {
    replies([{ ...r, ...failure }]);
    await expect(turn('Lower it', { onText: (d) => { shown += d; }, onTool: (c) => ran.push(c.id) })).rejects.toThrow(failure.error?.message ?? 'no reply');
  }
  expect([ran, shown]).toEqual([[], '']);
  expect(at.h).toEqual([{ role: 'user', content: 'Lower it\n\nLower it' }]);
});

describe('a conversation saved by an earlier version', () => {
  const user = (content: string) => ({ role: 'user' as const, content });
  it('of Anthropic: goes on without its empty replies, nor the calls of a model another took over from', () => {
    const fallback = { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } };
    const call = (id: string) => ({ type: 'tool_use', id, name: 'get_engine', input: {} }), result = (id: string) => ({ type: 'tool_result', tool_use_id: id, content: '{}' });
    const text = (t: string) => ({ type: 'text', text: t });
    const saved = [
      user('One'), { role: 'assistant', content: [] }, user('Two'), { role: 'assistant', content: [text(' \n')] },
      user('Three'), { role: 'assistant', content: [text('I look.'), call('a'), fallback, call('b')] }, { role: 'user', content: [result('a'), result('b')] },
      { role: 'assistant', content: [call('c'), fallback, text('Here.')] }, { role: 'user', content: [result('c')] }, { role: 'assistant', content: [text('That is it.')] },
    ] as AnthropicHistory;
    const clean = cleanAnthropic(saved);
    expect(clean).toEqual([
      user('One\n\nTwo\n\nThree'), { role: 'assistant', content: [text('I look.'), fallback, call('b')] }, { role: 'user', content: [result('b')] },
      { role: 'assistant', content: [fallback, text('Here.')] }, { role: 'assistant', content: [text('That is it.')] },
    ]);
    expect(cleanAnthropic(clean)).toEqual(clean);
  });

  it('of OpenRouter: goes on without its empty replies', () => {
    const calls = { role: 'assistant' as const, content: null, tool_calls: [{ id: 'a', type: 'function' as const, function: { name: 'get_engine', arguments: '{}' } }] };
    const rest: OpenRouterHistory = [calls, { role: 'tool', tool_call_id: 'a', content: '{}' }, { role: 'assistant', content: 'Here.' }];
    expect(cleanOpenRouter([user('One'), { role: 'assistant', content: null }, user('Two'), { role: 'assistant', content: '' }, user('Three'), ...rest])).toEqual([user('One\n\nTwo\n\nThree'), ...rest]);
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
  expect(body.thinking).toEqual({ type: 'adaptive', display: 'updates', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
  expect(beta.split(',')).toEqual(expect.arrayContaining(['thinking-binding-controls-2026-08-01', 'server-side-fallback-2026-07-01']));
  expect(beta).toContain('thinking-display-updates-2026-08-18');
  // Haiku has neither a fallback nor those notes, and asking for them is an error.
  replies([{ text: 'Hello.' }]);
  await chatAnthropic('k', 'claude-haiku-5-5', [], 'Hi', ctx(), 'en', quiet, () => {}, new AbortController().signal);
  expect(sent[0].body.fallbacks).toBeUndefined();
  expect(sent[0].beta).not.toMatch(/fallback|display/);
  expect(sent[0].body.thinking.display).toBeUndefined();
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
