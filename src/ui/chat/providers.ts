import Anthropic from '@anthropic-ai/sdk';
import { ChatContext, runTool, TOOLS } from './tools';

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

export async function chatAnthropic(
  key: string, model: string, history: AnthropicHistory, question: string, ctx: ChatContext, language: string, ev: ChatEvents, onHistory: OnHistory<AnthropicHistory>, signal: AbortSignal,
): Promise<void> {
  // The key is the user's own and stays in their browser: calling from the page is the point.
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
  const tools: Anthropic.Beta.BetaTool[] = TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema, eager_input_streaming: true }));
  // Haiku has no server-side fallback when a safety classifier declines.
  const fallback = !model.startsWith('claude-haiku');
  const messages: AnthropicHistory = ask(history, question);
  onHistory([...messages]);
  let retries = 0;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const stream = client.beta.messages.stream({
      model,
      max_tokens: 64000,
      system: systemPrompt(language),
      // The model's earlier reasoning is tied to the instructions and the tools it was sent with. When they are
      // not the same any more (a conversation from before an update of the app), it goes on without that
      // reasoning instead of being refused.
      thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
      // Each step sends the whole conversation again: what was already sent is read from the cache.
      cache_control: { type: 'ephemeral' },
      output_config: { effort: 'medium' },
      tools,
      messages,
      ...(fallback ? { fallbacks: 'default' as const } : {}),
      betas: ['thinking-binding-controls-2026-08-01', ...(fallback ? ['server-side-fallback-2026-07-01' as const] : [])],
    }, { signal });
    stream.on('text', ev.onText);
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
    if (message.stop_reason === 'refusal') { onHistory(history); throw new Error('refusal'); }
    if (message.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: message.content }); continue; }
    const uses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    messages.push({ role: 'assistant', content: message.content });
    if (!uses.length) { onHistory(messages); return; }
    // A tool input cut off by the length limit can parse as a valid, truncated object.
    if (message.stop_reason === 'max_tokens') throw new Error('max_tokens');
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const u of uses) {
      const { result, error } = await answer({ id: u.id, name: u.name, input: u.input }, ctx, ev, signal);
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
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export type OpenRouterHistory = OrMessage[];

const OPENROUTER = 'https://openrouter.ai/api/v1';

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
  onHistory([...messages]);
  const tools = TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await fetch(`${OPENROUTER}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Engine lab' },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: systemPrompt(language) }, ...messages], tools }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(`OpenRouter ${res.status}: ${(body as { error?: { message?: string } }).error?.message ?? res.statusText}`);
    }
    const data = await res.json() as { choices?: { message: OrMessage & { role: 'assistant' }; finish_reason?: string }[]; error?: { message?: string } };
    const choice = data.choices?.[0];
    if (!choice) throw new Error(data.error?.message ?? 'no reply');
    const msg = choice.message;
    if (msg.content) ev.onText(msg.content);
    messages.push({ role: 'assistant', content: msg.content ?? null, ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) });
    if (!msg.tool_calls?.length) { onHistory(messages); return; }
    for (const call of msg.tool_calls) {
      let input: unknown;
      try { input = JSON.parse(call.function.arguments || '{}'); } catch { input = undefined; }
      const { result } = await answer({ id: call.id, name: call.function.name, input }, ctx, ev, signal);
      messages.push({ role: 'tool', tool_call_id: call.id, content: result });
    }
    onHistory([...messages]);
    signal.throwIfAborted();
  }
  throw new Error('too many steps');
}
