import Anthropic from '@anthropic-ai/sdk';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CycleResult } from '../../core/simulator';
import type { UiState } from '../params';
import { poolEvaluate } from '../repairBox';
import type { useSimulation } from '../useSimulation';
import { live } from './live';
import { ANTHROPIC_MODELS, chatAnthropic, chatOpenRouter, cleanAnthropic, cleanOpenRouter, offered, openRouterModels, Provider } from './providers';
import { Reply } from './reply';
import { chatTitle, currentChatId, deleteAllChats, deleteChat, History, Item, listChats, MAX_AGE_DAYS, newChatId, saveChat, SavedChat, setCurrentChat } from './saved';
import { ChatContext, engineKey } from './tools';

const STORE = 'engine-lab-chat';
const load = (k: string) => { try { return localStorage.getItem(`${STORE}.${k}`) ?? ''; } catch { return ''; } };
const keep = (k: string, v: string) => { try { if (v) localStorage.setItem(`${STORE}.${k}`, v); else localStorage.removeItem(`${STORE}.${k}`); } catch { /* blocked storage: only for this visit */ } };

/** The model to start with: the one chosen last (OpenRouter's first comes with its list). */
const startModel = (provider: Provider) => (provider === 'anthropic' ? offered(load('model.anthropic')) : load('model.openrouter'));

/** OpenRouter model to start with: a current Claude if it has one, else the first that takes tools. */
function preferredOpenRouter(ids: string[]): string {
  return ids.find((m) => m === 'anthropic/claude-opus-5.6') ?? ids.find((m) => m.startsWith('anthropic/claude-opus')) ?? ids.find((m) => m.startsWith('anthropic/')) ?? ids[0] ?? '';
}

/** A conversation while the panel is open. A turn holds on to its own, as another may be on the screen by the time it ends. */
interface Conversation {
  id: string;
  /** As it was read or saved last (`SavedChat`). */
  rev?: string;
  items: Item[];
  history: History;
  /** The designs the model can refer to. */
  designs: ChatContext['designs'];
  /** Deleted: its turn must not save it again. */
  gone?: boolean;
}
const started = (provider: Provider): Conversation => ({ id: newChatId(), items: [], history: { provider, anthropic: [], openrouter: [] }, designs: new Map() });
const said = (x: Item) => x.kind !== 'assistant' || !!x.text.trim();
const conversation = (c: SavedChat): Conversation => ({
  id: c.id, rev: c.rev, items: c.items.filter(said), designs: new Map(c.designs),
  history: { ...c.history, anthropic: cleanAnthropic(c.history.anthropic), openrouter: cleanOpenRouter(c.history.openrouter) },
});

/** A chat with a language model that uses the app's tools, on the user's own key (BYOK). */
export default function ChatPanel({ sim, ui, setUi, onPlace, onClose }: {
  sim: ReturnType<typeof useSimulation>;
  ui: UiState;
  setUi: (f: (s: UiState) => UiState) => void;
  /** Another engine in the place of the one loaded. */
  onPlace: (engine: UiState) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [provider, setProvider] = useState<Provider>(() => (load('provider') as Provider) || 'anthropic');
  const [key, setKey] = useState(() => load(`key.${provider}`));
  const [model, setModel] = useState(() => startModel(provider));
  const [orModels, setOrModels] = useState<string[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(() => !load(`key.${provider}`));
  // The last conversation comes back when the panel opens again.
  const [first] = useState(() => {
    const last = listChats().find((c) => c.id === currentChatId());
    return last ? conversation(last) : started(provider);
  });
  /** The conversation on the screen. */
  const chat = useRef(first);
  const [items, setItems] = useState(first.items);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [pastOpen, setPastOpen] = useState(false);
  const [past, setPast] = useState<SavedChat[]>([]);
  const abort = useRef<AbortController | null>(null);
  const show = (at: Conversation, f: (xs: Item[]) => Item[]) => {
    at.items = f(at.items);
    if (chat.current === at) setItems(at.items);
  };
  /** Saved as its turns go, so that leaving it half-way (another conversation, the panel closed, the page loaded again) keeps what there is. */
  const persist = (at: Conversation) => {
    const items = at.items.filter(said);
    if (!items.length || at.gone) return;
    const saved = saveChat({ id: at.id, rev: at.rev, title: chatTitle(items), updated: Date.now(), items, history: at.history, designs: [...at.designs] });
    if (!saved) return;
    // Another tab went on with it: from here on, this is another conversation.
    if (saved.id !== at.id && chat.current === at) setCurrentChat(saved.id);
    Object.assign(at, saved);
  };
  // One for the panel's life: a turn goes on across renders.
  const [engine] = useState(() => live(ui, (next) => setUi(() => next), onPlace));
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
    setModel(startModel(provider));
    if (provider === 'openrouter' && !orModels.length) {
      openRouterModels().then((ids) => {
        setOrModels(ids);
        setModel((m) => m || preferredOpenRouter(ids));
      }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  /** What the tools of one turn work with. Once it is stopped they change nothing more, whatever they were waiting for. */
  const context = (at: Conversation, signal: AbortSignal): ChatContext => ({
    ui: engine.get,
    setUi: (f) => { signal.throwIfAborted(); engine.edit(f); },
    place: (x) => { signal.throwIfAborted(); engine.place(x); },
    evaluate: poolEvaluate(sim.chat, () => !signal.aborted, () => {}),
    point: (config, rpm, throttle) => new Promise<CycleResult>((resolve, reject) => {
      sim.chat.run([{ kind: 'diagPoint' as const, config, rpm, throttle }], (_i, m) => resolve(m.result), () => {}, (msg) => reject(new Error(msg)));
    }),
    t,
    designs: at.designs,
    known: engineKey(engine.get()),
  });

  const errorText = (e: unknown): string => {
    if (e instanceof Anthropic.AuthenticationError) return t('chat.errors.auth');
    if (e instanceof Anthropic.RateLimitError) return t('chat.errors.rate');
    if (e instanceof Anthropic.APIError) return t('chat.errors.api', { message: e.message });
    const msg = String((e as Error)?.message ?? e);
    if (msg === 'refusal' || msg === 'empty' || msg === 'max_tokens') return t(`chat.errors.${msg}`);
    if (/OpenRouter 401/.test(msg)) return t('chat.errors.auth');
    return t('chat.errors.api', { message: msg });
  };

  const send = async (text: string) => {
    pinned.current = true;
    if (!text.trim() || busy || !key || !model) return;
    const at = chat.current;
    // A conversation belongs to one provider (each keeps its own format): a switch starts afresh.
    if (at.history.provider !== provider) at.history = { provider, anthropic: [], openrouter: [] };
    setInput('');
    show(at, (xs) => [...xs, { kind: 'user', text }, { kind: 'assistant', text: '' }]);
    setCurrentChat(at.id);
    setBusy(true);
    const ac = new AbortController();
    abort.current = ac;
    const ev = {
      onText: (d: string) => show(at, (xs) => {
        const last = xs[xs.length - 1];
        return last?.kind === 'assistant' ? [...xs.slice(0, -1), { ...last, text: last.text + d }] : [...xs, { kind: 'assistant', text: d }];
      }),
      onTool: (c: { id: string; name: string; input: unknown; result?: string; error?: boolean }) => show(at, (xs) => {
        const i = xs.findIndex((x) => x.kind === 'tool' && x.id === c.id);
        // The reply goes on below the tool, in a new paragraph.
        if (i < 0) return [...xs.filter((x, k) => !(k === xs.length - 1 && x.kind === 'assistant' && !x.text)), { kind: 'tool', ...c }, { kind: 'assistant', text: '' }];
        return xs.map((x, k) => (k === i ? { kind: 'tool', ...c } : x));
      }),
    };
    const { history } = at, ctx = context(at, ac.signal);
    const lang = (history.language ??= i18n.language);
    try {
      if (provider === 'anthropic') await chatAnthropic(key, model, history.anthropic, text, ctx, lang, ev, (h) => { history.anthropic = h; persist(at); }, ac.signal);
      else await chatOpenRouter(key, model, history.openrouter, text, ctx, lang, ev, (h) => { history.openrouter = h; persist(at); }, ac.signal);
    } catch (e) {
      if (!ac.signal.aborted) show(at, (xs) => [...xs, { kind: 'error', text: errorText(e) }]);
    } finally {
      show(at, (xs) => xs.filter(said));
      persist(at);
      if (abort.current === ac) {
        abort.current = null;
        setBusy(false);
      }
    }
  };
  const stop = () => { abort.current?.abort(); sim.chat.cancel(); };
  // Taken off the screen with a turn going on (the simple mode was opened): nobody would see what it does.
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Puts a conversation on the screen. The turn of the one before is stopped, and saved as far as it went. */
  const turnTo = (c: Conversation) => {
    stop();
    chat.current = c;
    pinned.current = true;
    setItems(c.items);
    setPastOpen(false);
  };
  const reset = () => {
    setCurrentChat('');
    turnTo(started(provider));
  };
  const open = (c: SavedChat) => {
    if (c.id === chat.current.id) { setPastOpen(false); return; }
    setCurrentChat(c.id);
    if (c.history.provider !== provider) setProvider(c.history.provider);
    // The list may have been drawn before its last turn was saved.
    turnTo(conversation(listChats().find((x) => x.id === c.id) ?? c));
  };
  const forget = () => { chat.current.gone = true; reset(); };
  const remove = (id: string) => {
    deleteChat(id);
    if (id === chat.current.id) forget();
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
              <li key={c.id} className={c.id === chat.current.id ? 'current' : ''}>
                <button className="link chat-past-open" onClick={() => open(c)}>
                  <span>{c.title || '…'}</span>
                  <small className="hint">{when(c.updated)} · {t(`chat.providers.${c.history.provider}`)}</small>
                </button>
                <button className="link" onClick={() => remove(c.id)} aria-label={t('chat.delete')} title={t('chat.delete')}>🗑</button>
              </li>
            ))}
          </ul>
          {past.length > 0 && <button className="link" onClick={() => { deleteAllChats(); forget(); setPast([]); }}>{t('chat.deleteAll')}</button>}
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
          if (x.kind === 'assistant') return x.text ? <div key={i} className="chat-msg assistant md"><Reply text={x.text} /></div> : null;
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
