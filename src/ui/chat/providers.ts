import Anthropic from '@anthropic-ai/sdk';
import { CHANGES_ENGINE, ChatContext, runTool, TOOLS } from './tools';

/**
 * The chat's language model, with the user's own key (kept in their browser, sent only to
 * that provider). Each provider keeps its conversation in its own format.
 */
export type Provider = 'anthropic' | 'openrouter';

export interface ChatEvents {
  /** Text of the reply as it arrives. */
  onText: (delta: string) => void;
  /** A tool starts or ends (result is JSON text; error when it failed). */
  onTool: (call: { id: string; name: string; input: unknown; result?: string; error?: boolean }) => void;
}

/**
 * The conversation, each time it reaches a point it can go on from: the question asked, every tool call
 * of a step answered, the reply finished. A turn that fails or is stopped leaves it at the last of them,
 * so the next one knows what was asked and what the tools already changed.
 */
export type OnHistory<H> = (history: H) => void;

/** Opus 5.5 stays for accounts with zero data retention, which Opus 5.6 does not take. */
export const ANTHROPIC_MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-5-5'];

/** The model to use where this one was chosen: itself while it is offered, today's of its family after, or the first. */
export const offered = (model: string): string =>
  ANTHROPIC_MODELS.find((m) => m === model) ?? ANTHROPIC_MODELS.find((m) => m.split('-')[1] === model.split('-')[1]) ?? ANTHROPIC_MODELS[0];

/** Turns without a final answer before giving up (each one is a model call). */
const MAX_TURNS = 16;

export function systemPrompt(language: string): string {
  return [
    'You are the assistant of Engine lab, an educational internal-combustion engine simulator that runs in the browser.',
    'The model is a 0-D crank-angle simulation: cylinder thermodynamics with real gas properties, Wiebe combustion (diesel: injection and ignition delay), Woschni heat transfer, Chen-Flynn friction, knock by an autoignition integral, gas exchange through valves, tuned runners and plenums, a turbocharger, EGR and an ECU with maps and knock control.',
    'Use the tools to look at the loaded engine, simulate it, diagnose it, find fixes and design engines. Every number you give about this engine must come from a tool result; say when something is a general rule rather than a simulated value.',
    'With the ECU on, spark, mixture, boost, injection timing, smoke limit, EGR and cams come from its maps, not from the sidebar: read them with get_ecu and change them with set_ecu_map. A remap or "stage 1" is ECU work: prefer apply_calibration (goal stage1) when get_ecu says one comes precalculated.',
    'To try settings quickly (a power test, "what if it had 2 bar of boost"), you may switch the ECU off (set_ecu) and set spark, lambda or smoke limit, boost and injection timing on the sidebar (set_parameters): one value holds at every rpm, so it is quicker than editing every map cell. Say that it is a test: without the ECU there is no knock control, no rev limiter and no per-rpm map, so it is not a calibration; switch it back on (or apply a calibration) for the real thing.',
    'Change the engine (set_parameters, set_ecu, set_ecu_map, apply_calibration, apply_fixes, use_design) only when the user asked for it or agreed; say what you changed.',
    'The user may know little about engines: explain the physics behind each answer plainly, briefly, with the numbers that matter.',
    `Reply in the user's language (the app is in ${language === 'es' ? 'Spanish' : 'English'}). Short paragraphs, no tables unless they help.`,
  ].join('\n');
}

/** The conversation with a question more: in the message of the one before, if that one got no reply. */
function ask<M extends { role: string; content?: unknown }>(history: M[], question: string): (M | { role: 'user'; content: string })[] {
  const last = history.at(-1);
  return last?.role === 'user' && typeof last.content === 'string'
    ? [...history.slice(0, -1), { role: 'user', content: `${last.content}\n\n${question}` }]
    : [...history, { role: 'user', content: question }];
}

/** Tool input checks the model's arguments; the tools also check their own. */
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** What the tools of a turn have changed in the engine, in short: for the conversation that goes on without that turn. */
class Changes {
  private list: string[] = [];
  add(name: string, input: unknown, error: boolean) {
    if (!error && CHANGES_ENGINE.has(name)) this.list.push(`${name} ${JSON.stringify(input).slice(0, 300)}`);
  }
  /** The conversation without the turn, with a note of what it changed if it changed anything. */
  noted<M extends { role: string; content?: unknown }>(history: M[]) {
    return this.list.length
      ? ask(history, `[From the app: a question was left out of this conversation. Before that, these tools had already changed the engine, and the changes stand: ${this.list.join('; ')}]`)
      : history;
  }
}

/** What the calls that a stop leaves undone are answered with: a call without an answer is refused on the next turn. */
const STOPPED = JSON.stringify({ error: 'stopped by the user before it finished' });

/** A tool run that a stop interrupts (its simulations are cancelled and never answer). */
function toolRun(name: string, input: Record<string, unknown>, ctx: ChatContext, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('aborted')); return; }
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    runTool(name, input, ctx).then(resolve, reject);
  });
}

/** One tool call answered, whatever happens to it, and shown. */
async function answer(call: { id: string; name: string; input: unknown }, ctx: ChatContext, ev: ChatEvents, signal: AbortSignal): Promise<{ result: string; error: boolean }> {
  ev.onTool(call);
  let result: string, error: boolean;
  try {
    result = isObject(call.input) ? await toolRun(call.name, call.input, ctx, signal) : JSON.stringify({ error: 'the input must be a JSON object' });
    error = result.startsWith('{"error"');
  } catch (e) {
    result = signal.aborted ? STOPPED : JSON.stringify({ error: String((e as Error).message ?? e) });
    error = true;
  }
  ev.onTool({ ...call, result, error });
  return { result, error };
}

// ---- Anthropic --------------------------------------------------------------------------

export type AnthropicHistory = Anthropic.Beta.BetaMessageParam[];

/** Left out of the turn sent back when another model took over after them: it did not read them, and the call was never its own. */
const BEFORE_FALLBACK = new Set(['tool_use', 'thinking', 'redacted_thinking', 'connector_text']);
/**
 * What to keep of a reply: all of it, unless a safety classifier stopped the model half-way and another went on
 * (docs: refusals-and-fallback/server-side-fallback/responses, "Send the turn back").
 */
function kept<B extends { type: string }>(content: B[]): B[] {
  const last = content.map((b) => b.type).lastIndexOf('fallback');
  return content.filter((b, i) => i > last || !BEFORE_FALLBACK.has(b.type));
}
const hasFallback = (messages: AnthropicHistory) => messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'fallback'));

/** What was said one after the other with no reply between goes in one message, as `ask` leaves it. */
const joined = <M extends { role: string; content?: unknown }>(messages: M[]): M[] =>
  messages.reduce<M[]>((all, m) => (m.role === 'user' && typeof m.content === 'string' ? (ask(all, m.content) as M[]) : [...all, m]), []);
const blank = (text: unknown) => typeof text !== 'string' || !text.trim();

/** A conversation saved by an earlier version, without what would now have it refused: replies with nothing in them, and the calls `kept` leaves out. */
export function cleanAnthropic(history: AnthropicHistory): AnthropicHistory {
  const left = new Set<string>();
  const out: AnthropicHistory = [];
  for (const m of history) {
    if (typeof m.content === 'string' || m.role === 'system') { if (!blank(m.content)) out.push(m); continue; }
    const content = m.role === 'assistant' ? kept(m.content) : m.content.filter((b) => b.type !== 'tool_result' || !left.has(b.tool_use_id));
    for (const b of m.content) if (b.type === 'tool_use' && !content.includes(b)) left.add(b.id);
    if (content.some((b) => b.type === 'tool_use' || b.type === 'tool_result' || (b.type === 'text' && !blank(b.text)))) out.push({ role: m.role, content });
  }
  return joined(out);
}

export async function chatAnthropic(
  key: string, model: string, history: AnthropicHistory, question: string, ctx: ChatContext, language: string, ev: ChatEvents, onHistory: OnHistory<AnthropicHistory>, signal: AbortSignal,
): Promise<void> {
  // The key is the user's own and stays in their browser: calling from the page is the point.
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
  const tools: Anthropic.Beta.BetaTool[] = TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema, eager_input_streaming: true }));
  // Haiku has no server-side fallback when a safety classifier declines, and writes no progress notes.
  const haiku = model.startsWith('claude-haiku');
  const messages: AnthropicHistory = ask(history, question);
  const changes = new Changes();
  onHistory([...messages]);
  let retries = 0;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const stream = client.beta.messages.stream({
      model,
      max_tokens: 64000,
      system: systemPrompt(language),
      // The model's earlier reasoning is tied to the instructions and the tools it was sent with. When they are
      // not the same any more (a conversation from before an update of the app), it goes on without that
      // reasoning instead of being refused. `updates`: what it says between tools comes as thinking, with its text.
      thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' }, ...(haiku ? {} : { display: 'updates' as const }) },
      // Each step sends the whole conversation again: what was already sent is read from the cache.
      cache_control: { type: 'ephemeral' },
      output_config: { effort: 'medium' },
      tools,
      messages,
      ...(haiku ? {} : { fallbacks: 'default' as const }),
      betas: [
        'thinking-binding-controls-2026-08-01',
        ...(haiku ? [] : ['thinking-display-updates-2026-08-18' as const]),
        // A conversation where another model took over is only accepted with it, whatever the model now.
        ...(!haiku || hasFallback(messages) ? ['server-side-fallback-2026-07-01' as const] : []),
      ],
    }, { signal });
    stream.on('text', ev.onText);
    stream.on('thinking', ev.onText);
    stream.on('contentBlock', (b) => { if (b.type === 'thinking' && b.thinking) ev.onText('\n\n'); });
    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await stream.finalMessage();
      retries = 0;
    } catch (err) {
      // A tool input that could not be parsed, or a dropped connection: the turn again.
      if (err instanceof Anthropic.APIError || signal.aborted || retries++ >= 2) throw err;
      continue;
    }
    // The question goes too: with it in the conversation, every one after would be refused as well.
    if (message.stop_reason === 'refusal') { onHistory(changes.noted(history)); throw new Error('refusal'); }
    const content = kept(message.content);
    if (message.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content }); continue; }
    const uses = content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    // Only a turn that ended to call its tools has them whole: one cut off by a limit can parse as a valid, truncated object.
    if (message.stop_reason !== 'tool_use' || !uses.length) {
      if (uses.length) throw new Error(message.stop_reason ?? 'no reply');
      // Nothing said: kept, the conversation could not go on from it.
      if (!content.some((b) => b.type === 'text' && b.text.trim())) throw new Error(message.stop_reason === 'max_tokens' ? 'max_tokens' : 'empty');
      messages.push({ role: 'assistant', content });
      onHistory(messages);
      return;
    }
    messages.push({ role: 'assistant', content });
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const u of uses) {
      const { result, error } = await answer({ id: u.id, name: u.name, input: u.input }, ctx, ev, signal);
      changes.add(u.name, u.input, error);
      results.push({ type: 'tool_result', tool_use_id: u.id, content: result, ...(error ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
    onHistory([...messages]);
    signal.throwIfAborted();
  }
  throw new Error('too many steps');
}

// ---- OpenRouter (OpenAI-style chat completions) -----------------------------------------

type OrMessage =
  | { role: 'system' | 'user'; content: string }
  // `reasoning_details`: the reasoning of the model `reasoning_of`, which goes back to it exactly as it came, and to no other.
  | { role: 'assistant'; content: string | null; reasoning_details?: unknown; reasoning_of?: string; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export type OpenRouterHistory = OrMessage[];

const OPENROUTER = 'https://openrouter.ai/api/v1';

/** As `cleanAnthropic`. */
export const cleanOpenRouter = (history: OpenRouterHistory): OpenRouterHistory => joined(history.filter((m) => m.role !== 'assistant' || m.tool_calls?.length || !blank(m.content)));

/** A message as `model` is sent it. */
function sentTo(model: string, m: OrMessage): OrMessage {
  if (m.role !== 'assistant') return m;
  const { reasoning_details, reasoning_of, ...rest } = m;
  return reasoning_details && reasoning_of === model ? { ...rest, reasoning_details } : rest;
}

/** The models OpenRouter offers that can use tools (public list, no key needed). */
export async function openRouterModels(): Promise<string[]> {
  const res = await fetch(`${OPENROUTER}/models`);
  if (!res.ok) return [];
  const data = (await res.json()) as { data?: { id: string; supported_parameters?: string[] }[] };
  return (data.data ?? []).filter((m) => m.supported_parameters?.includes('tools')).map((m) => m.id);
}

export async function chatOpenRouter(
  key: string, model: string, history: OpenRouterHistory, question: string, ctx: ChatContext, language: string, ev: ChatEvents, onHistory: OnHistory<OpenRouterHistory>, signal: AbortSignal,
): Promise<void> {
  const messages: OpenRouterHistory = ask(history, question);
  const changes = new Changes();
  onHistory([...messages]);
  const tools = TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await fetch(`${OPENROUTER}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Engine lab' },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: systemPrompt(language) }, ...messages.map((m) => sentTo(model, m))], tools }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(`OpenRouter ${res.status}: ${(body as { error?: { message?: string } }).error?.message ?? res.statusText}`);
    }
    const data = await res.json() as { choices?: { message?: OrMessage & { role: 'assistant' }; finish_reason?: string; error?: { message?: string } }[]; error?: { message?: string } };
    const choice = data.choices?.[0];
    // A provider that fails half-way leaves what it had: no answer, and its calls may not be whole.
    const msg = choice?.finish_reason === 'error' || choice?.error ? undefined : choice?.message;
    if (!choice || !msg) throw new Error(choice?.error?.message ?? data.error?.message ?? 'no reply');
    if (msg.content) ev.onText(msg.content);
    const calls = msg.tool_calls ?? [];
    if (choice.finish_reason === 'content_filter') { onHistory(changes.noted(history)); throw new Error('refusal'); }
    // Cut off by the limit, a call can parse as a valid, truncated one; and with nothing said, the conversation could not go on from it.
    if (choice.finish_reason === 'length' && (calls.length || !msg.content?.trim())) throw new Error('max_tokens');
    if (!calls.length && !msg.content?.trim()) throw new Error('empty');
    messages.push({ role: 'assistant', content: msg.content ?? null, ...(msg.reasoning_details ? { reasoning_details: msg.reasoning_details, reasoning_of: model } : {}), ...(calls.length ? { tool_calls: calls } : {}) });
    if (!calls.length) { onHistory(messages); return; }
    for (const call of calls) {
      let input: unknown;
      try { input = JSON.parse(call.function.arguments || '{}'); } catch { input = undefined; }
      const { result, error } = await answer({ id: call.id, name: call.function.name, input }, ctx, ev, signal);
      changes.add(call.function.name, input, error);
      messages.push({ role: 'tool', tool_call_id: call.id, content: result });
    }
    onHistory([...messages]);
    signal.throwIfAborted();
  }
  throw new Error('too many steps');
}
