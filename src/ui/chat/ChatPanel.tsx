import Anthropic from '@anthropic-ai/sdk';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { EngineConfig } from '../../core/config';
import { CycleResult } from '../../core/simulator';
import type { UiState } from '../params';
import { poolEvaluate } from '../repairBox';
import type { useSimulation } from '../useSimulation';
import { live } from './live';
import { ANTHROPIC_MODELS, chatAnthropic, chatOpenRouter, openRouterModels, Provider } from './providers';
import { chatTitle, currentChatId, deleteAllChats, deleteChat, History, Item, listChats, MAX_AGE_DAYS, newChatId, saveChat, SavedChat, setCurrentChat } from './saved';
import { ChatContext } from './tools';

const STORE = 'engine-lab-chat';
const load = (k: string) => { try { return localStorage.getItem(`${STORE}.${k}`) ?? ''; } catch { return ''; } };
const keep = (k: string, v: string) => { try { if (v) localStorage.setItem(`${STORE}.${k}`, v); else localStorage.removeItem(`${STORE}.${k}`); } catch { /* blocked storage: only for this visit */ } };

/** OpenRouter model to start with: a current Claude if it has one, else the first that takes tools. */
function preferredOpenRouter(ids: string[]): string {
  return ids.find((m) => m === 'anthropic/claude-opus-5.5') ?? ids.find((m) => m.startsWith('anthropic/claude-opus')) ?? ids.find((m) => m.startsWith('anthropic/')) ?? ids[0] ?? '';
}

/** A chat with a language model that uses the app's tools, on the user's own key (BYOK). */
export default function ChatPanel({ sim, ui, setUi, onClose }: {
  sim: ReturnType<typeof useSimulation>;
  ui: UiState;
  setUi: (f: (s: UiState) => UiState) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [provider, setProvider] = useState<Provider>(() => (load('provider') as Provider) || 'anthropic');
  const [key, setKey] = useState(() => load(`key.${provider}`));
  const [model, setModel] = useState(() => load(`model.${provider}`) || (provider === 'anthropic' ? ANTHROPIC_MODELS[0] : ''));
  const [orModels, setOrModels] = useState<string[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(() => !load(`key.${provider}`));
  // The last conversation comes back when the panel opens again.
  const [restored] = useState<SavedChat | undefined>(() => listChats().find((c) => c.id === currentChatId()));
  const [items, setItemsState] = useState<Item[]>(() => restored?.items ?? []);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [pastOpen, setPastOpen] = useState(false);
  const [past, setPast] = useState<SavedChat[]>([]);
  const chatId = useRef(restored?.id ?? newChatId());
  const history = useRef<History>(restored?.history ?? { provider, anthropic: [], openrouter: [] });
  const abort = useRef<AbortController | null>(null);
  const designs = useRef(new Map<string, { config: EngineConfig; template: string }>(restored?.designs ?? []));
  // A mirror of the items, so a turn can still be saved when the panel was closed while it ran.
  const itemsRef = useRef(items);
  const setItems = (f: (xs: Item[]) => Item[]) => {
    itemsRef.current = f(itemsRef.current);
    setItemsState(itemsRef.current);
  };
  const persist = () => {
    if (!itemsRef.current.length) return;
    saveChat({ id: chatId.current, title: chatTitle(itemsRef.current), updated: Date.now(), items: itemsRef.current, history: history.current, designs: [...designs.current] });
  };
  // One for the panel's life: a turn goes on across renders.
  const [engine] = useState(() => live(ui, (next) => setUi(() => next)));
  engine.shown(ui);
  const log = useRef<HTMLDivElement>(null);
  // Follow new output only while the reader is at the bottom, so scrolling up to read is not undone.
  const pinned = useRef(true);
  useEffect(() => {
    const el = log.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  // Switching provider: its own key and model, and the list of OpenRouter models.
  useEffect(() => {
    keep('provider', provider);
    setKey(load(`key.${provider}`));
    setModel(load(`model.${provider}`) || (provider === 'anthropic' ? ANTHROPIC_MODELS[0] : ''));
    if (provider === 'openrouter' && !orModels.length) {
      openRouterModels().then((ids) => {
        setOrModels(ids);
        setModel((m) => m || preferredOpenRouter(ids));
      }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  const ctx: ChatContext = {
    ui: engine.get,
    setUi: engine.edit,
    evaluate: poolEvaluate(sim.chat, () => !abort.current?.signal.aborted, () => {}),
    point: (config, rpm, throttle) => new Promise<CycleResult>((resolve, reject) => {
      sim.chat.run([{ kind: 'diagPoint' as const, config, rpm, throttle }], (_i, m) => resolve(m.result), () => {}, (msg) => reject(new Error(msg)));
    }),
    t,
    designs: designs.current,
  };

  const errorText = (e: unknown): string => {
    if (e instanceof Anthropic.AuthenticationError) return t('chat.errors.auth');
    if (e instanceof Anthropic.RateLimitError) return t('chat.errors.rate');
    if (e instanceof Anthropic.APIError) return t('chat.errors.api', { message: e.message });
    const msg = String((e as Error)?.message ?? e);
    if (msg === 'refusal') return t('chat.errors.refusal');
    if (/OpenRouter 401/.test(msg)) return t('chat.errors.auth');
    return t('chat.errors.api', { message: msg });
  };

  const send = async (text: string) => {
    pinned.current = true;
    if (!text.trim() || busy || !key || !model) return;
    // A conversation belongs to one provider (each keeps its own format): a switch starts afresh.
    if (history.current.provider !== provider) history.current = { provider, anthropic: [], openrouter: [] };
    // The conversation this turn belongs to: another may be open by the time it ends.
    const at = history.current;
    const show = (f: (xs: Item[]) => Item[]) => { if (history.current === at) setItems(f); };
    setInput('');
    setItems((xs) => [...xs, { kind: 'user', text }, { kind: 'assistant', text: '' }]);
    setBusy(true);
    const ac = new AbortController();
    abort.current = ac;
    const ev = {
      onText: (d: string) => show((xs) => {
        const last = xs[xs.length - 1];
        return last?.kind === 'assistant' ? [...xs.slice(0, -1), { ...last, text: last.text + d }] : [...xs, { kind: 'assistant', text: d }];
      }),
      onTool: (c: { id: string; name: string; input: unknown; result?: string; error?: boolean }) => show((xs) => {
        const i = xs.findIndex((x) => x.kind === 'tool' && x.id === c.id);
        // The reply goes on below the tool, in a new paragraph.
        if (i < 0) return [...xs.filter((x, k) => !(k === xs.length - 1 && x.kind === 'assistant' && !x.text)), { kind: 'tool', ...c }, { kind: 'assistant', text: '' }];
        return xs.map((x, k) => (k === i ? { kind: 'tool', ...c } : x));
      }),
    };
    const lang = i18n.language;
    try {
      if (provider === 'anthropic') await chatAnthropic(key, model, at.anthropic, text, ctx, lang, ev, (h) => { at.anthropic = h; }, ac.signal);
      else await chatOpenRouter(key, model, at.openrouter, text, ctx, lang, ev, (h) => { at.openrouter = h; }, ac.signal);
    } catch (e) {
      if (!ac.signal.aborted) show((xs) => [...xs, { kind: 'error', text: errorText(e) }]);
    } finally {
      show((xs) => xs.filter((x) => !(x.kind === 'assistant' && !x.text)));
      if (history.current === at) persist();
      setBusy(false);
      abort.current = null;
    }
  };
  const stop = () => { abort.current?.abort(); sim.chat.cancel(); };
  // Taken off the screen with a turn going on (the simple mode was opened): nobody would see what it does.
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps
  const reset = () => {
    stop();
    chatId.current = newChatId();
    setCurrentChat('');
    history.current = { provider, anthropic: [], openrouter: [] };
    designs.current.clear();
    setItems(() => []);
    setPastOpen(false);
  };
  const open = (c: SavedChat) => {
    stop();
    chatId.current = c.id;
    setCurrentChat(c.id);
    history.current = c.history;
    designs.current = new Map(c.designs);
    if (c.history.provider !== provider) setProvider(c.history.provider);
    pinned.current = true;
    setItems(() => c.items);
    setPastOpen(false);
  };
  const remove = (id: string) => {
    deleteChat(id);
    if (id === chatId.current) reset();
    setPast(listChats());
  };
  const when = (ms: number) => new Date(ms).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' });

  const ready = !!key && !!model;
  return (
    <aside className="chat-panel" aria-label={t('chat.title')}>
      <header className="chat-head">
        <strong>{t('chat.title')}</strong>
        <button className="link" onClick={() => setSettingsOpen((o) => !o)} aria-expanded={settingsOpen}>⚙ {t('chat.settings')}</button>
        <button className="link" onClick={() => { setPast(listChats()); setPastOpen((o) => !o); }} aria-expanded={pastOpen} disabled={busy}>🕘 {t('chat.past')}</button>
        {items.length > 0 && <button className="link" onClick={reset}>{t('chat.new')}</button>}
        <button className="link" onClick={() => { stop(); onClose(); }} aria-label={t('app.close')}>✕</button>
      </header>

      {settingsOpen && (
        <div className="chat-settings">
          <div className="seg" role="radiogroup" aria-label={t('chat.provider')}>
            {(['anthropic', 'openrouter'] as const).map((p) => (
              <button key={p} role="radio" aria-checked={provider === p} className={provider === p ? 'active' : ''} disabled={busy} onClick={() => setProvider(p)}>{t(`chat.providers.${p}`)}</button>
            ))}
          </div>
          <label>
            {t('chat.key')}
            <input type="password" autoComplete="off" spellCheck={false} value={key} placeholder={provider === 'anthropic' ? 'sk-ant-…' : 'sk-or-…'}
              onChange={(e) => { setKey(e.target.value.trim()); keep(`key.${provider}`, e.target.value.trim()); }} />
          </label>
          <p className="hint">
            {t(`chat.keyHelp.${provider}`)}{' '}
            <a href={provider === 'anthropic' ? 'https://console.anthropic.com/settings/keys' : 'https://openrouter.ai/keys'} target="_blank" rel="noreferrer">{t('chat.getKey')}</a>
          </p>
          <label>
            {t('chat.model')}
            {provider === 'anthropic'
              ? <select value={model} onChange={(e) => { setModel(e.target.value); keep(`model.${provider}`, e.target.value); }}>
                  {ANTHROPIC_MODELS.map((m) => <option key={m} value={m}>{t(`chat.models.${m}`, { defaultValue: m })}</option>)}
                </select>
              : <>
                  <input list="chat-or-models" value={model} spellCheck={false} onChange={(e) => { setModel(e.target.value); keep(`model.${provider}`, e.target.value); }} />
                  <datalist id="chat-or-models">{orModels.map((m) => <option key={m} value={m} />)}</datalist>
                </>}
          </label>
          <p className="hint">{t('chat.privacy')}</p>
          {ready && <button onClick={() => setSettingsOpen(false)}>{t('chat.done')}</button>}
        </div>
      )}

      {pastOpen && (
        <div className="chat-past">
          <p className="hint">{t('chat.pastHelp', { days: MAX_AGE_DAYS })}</p>
          {past.length === 0 && <p className="hint">{t('chat.pastNone')}</p>}
          <ul>
            {past.map((c) => (
              <li key={c.id} className={c.id === chatId.current ? 'current' : ''}>
                <button className="link chat-past-open" onClick={() => open(c)}>
                  <span>{c.title || '…'}</span>
                  <small className="hint">{when(c.updated)} · {t(`chat.providers.${c.history.provider}`)}</small>
                </button>
                <button className="link" onClick={() => remove(c.id)} aria-label={t('chat.delete')} title={t('chat.delete')}>🗑</button>
              </li>
            ))}
          </ul>
          {past.length > 0 && <button className="link" onClick={() => { deleteAllChats(); reset(); setPast([]); }}>{t('chat.deleteAll')}</button>}
        </div>
      )}

      <div className="chat-log" aria-live="polite" ref={log} onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {items.length === 0 && (
          <div className="chat-empty">
            <p className="hint">{t('chat.intro')}</p>
            {(['whatsWrong', 'fix', 'design', 'why'] as const).map((s) => (
              <button key={s} className="chat-suggestion" disabled={!ready || busy} onClick={() => send(t(`chat.suggestions.${s}`))}>{t(`chat.suggestions.${s}`)}</button>
            ))}
          </div>
        )}
        {items.map((x, i) => {
          if (x.kind === 'user') return <div key={i} className="chat-msg user">{x.text}</div>;
          if (x.kind === 'assistant') return x.text ? <div key={i} className="chat-msg assistant md"><Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> }}>{x.text}</Markdown></div> : null;
          if (x.kind === 'error') return <div key={i} className="chat-msg error">⚠ {x.text}</div>;
          return (
            <details key={i} className={`chat-tool ${x.result === undefined ? 'running' : x.error ? 'failed' : 'done'}`}>
              <summary>{x.result === undefined ? '⏳' : x.error ? '⚠' : '✓'} {t(`chat.tools.${x.name}`, { defaultValue: x.name })}</summary>
              <pre>{JSON.stringify(x.input, null, 1)}{x.result ? `\n→ ${x.result.length > 3000 ? `${x.result.slice(0, 3000)}…` : x.result}` : ''}</pre>
            </details>
          );
        })}
        {busy && <div className="hint chat-thinking">{t('chat.working')}</div>}
      </div>

      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea value={input} rows={2} placeholder={ready ? t('chat.placeholder') : t('chat.needKey')} disabled={!ready}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input); } }} />
        {busy ? <button type="button" onClick={stop}>■ {t('chat.stop')}</button> : <button type="submit" className="primary" disabled={!ready || !input.trim()}>{t('chat.send')}</button>}
      </form>
    </aside>
  );
}
