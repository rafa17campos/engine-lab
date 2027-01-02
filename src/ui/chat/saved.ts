import type { EngineConfig } from '../../core/config';
import type { AnthropicHistory, OpenRouterHistory, Provider } from './providers';

export type Item =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; result?: string; error?: boolean }
  | { kind: 'error'; text: string };

export interface History {
  provider: Provider;
  anthropic: AnthropicHistory;
  openrouter: OpenRouterHistory;
  /** The app's language when it started: the instructions sent with it stay the same to its end. Missing in older ones. */
  language?: string;
}

/** A conversation as kept in this browser: what is shown, what the model is sent, and the designs it can refer to. */
export interface SavedChat {
  id: string;
  title: string;
  updated: number;
  items: Item[];
  history: History;
  designs: [string, { config: EngineConfig; template: string }][];
  /** Another each time it is saved: how a tab knows that another one has gone on with it. */
  rev?: string;
}

const KEY = 'engine-lab-chat.conversations';
const CURRENT = 'engine-lab-chat.current';
/** The ids of those deleted last, for the other tabs that still have them open. */
const DELETED = 'engine-lab-chat.deleted';
const MAX_DELETED = 100;
/** Conversations not touched for this long are dropped. */
export const MAX_AGE_DAYS = 30;
/** Total stored, in characters of JSON (localStorage holds about 5 M per site, shared with the rest of the app). */
export const MAX_CHARS = 2_000_000;
export const MAX_COUNT = 30;

const readList = <T>(key: string): T[] => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch { return []; }
};
const read = () => readList<SavedChat>(KEY);

/** Newest first, within age, count and size; the oldest go first when over. */
export function prune(list: SavedChat[], now = Date.now()): SavedChat[] {
  const fresh = list.filter((c) => now - c.updated < MAX_AGE_DAYS * 86_400_000).sort((a, b) => b.updated - a.updated).slice(0, MAX_COUNT);
  const out: SavedChat[] = [];
  let size = 2;
  for (const c of fresh) {
    const n = JSON.stringify(c).length + 1;
    if (size + n > MAX_CHARS) continue;
    out.push(c);
    size += n;
  }
  return out;
}

export const listChats = (): SavedChat[] => prune(read());

/**
 * Saves a conversation, `rev` being the one it had when this tab read or saved it last, and says what it is
 * saved as: under another id if another tab has gone on with it since, so that both stay. Undefined if it is
 * not saved: another tab deleted it, or it does not fit, and then what was saved stays as it was.
 */
export function saveChat(c: SavedChat): { id: string; rev: string } | undefined {
  const all = read(), there = all.find((x) => x.id === c.id);
  if (!there && readList<string>(DELETED).includes(c.id)) return undefined;
  const now = { id: there && there.rev !== c.rev ? newChatId() : c.id, rev: newChatId() };
  const entry: SavedChat = { ...c, ...now };
  // A full storage (other data of the app, or a small browser quota): the oldest go until it fits.
  for (let l = prune([entry, ...all.filter((x) => x.id !== now.id)]); l.includes(entry); l = l.slice(0, -1)) {
    try {
      localStorage.setItem(KEY, JSON.stringify(l));
      return now;
    } catch { /* without the oldest */ }
  }
  return undefined;
}

function drop(gone: (c: SavedChat) => boolean): void {
  const all = read(), left = all.filter((c) => !gone(c));
  try {
    if (left.length) localStorage.setItem(KEY, JSON.stringify(left)); else localStorage.removeItem(KEY);
    localStorage.setItem(DELETED, JSON.stringify([...all.filter(gone).map((c) => c.id), ...readList<string>(DELETED)].slice(0, MAX_DELETED)));
  } catch { /* blocked storage */ }
}

export function deleteChat(id: string): void {
  drop((c) => c.id === id);
  if (currentChatId() === id) setCurrentChat('');
}

export function deleteAllChats(): void {
  drop(() => true);
  setCurrentChat('');
}

export const currentChatId = (): string => { try { return localStorage.getItem(CURRENT) ?? ''; } catch { return ''; } };
export const setCurrentChat = (id: string): void => {
  try { if (id) localStorage.setItem(CURRENT, id); else localStorage.removeItem(CURRENT); } catch { /* blocked storage */ }
};

export const newChatId = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** First words of the first question. */
export function chatTitle(items: Item[]): string {
  const first = items.find((x) => x.kind === 'user')?.text.trim().replace(/\s+/g, ' ') ?? '';
  return first.length > 60 ? `${first.slice(0, 57)}…` : first;
}
