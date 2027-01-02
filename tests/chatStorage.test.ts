// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteAllChats, deleteChat, listChats, MAX_CHARS, type SavedChat, saveChat } from '../src/ui/chat/saved';

const KEY = 'engine-lab-chat.conversations';
let clock = Date.now() - 1000;
const chat = (id: string, text = 'x', rev?: string): SavedChat => ({
  id, rev, title: id, updated: ++clock, items: [{ kind: 'user', text }], history: { provider: 'anthropic', anthropic: [], openrouter: [] }, designs: [],
});
const texts = () => listChats().map((c) => (c.items[0] as { text: string }).text);

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

/** A browser that keeps this many characters in all, and no more. */
function quota(chars: number) {
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    if (v.length > chars) throw new DOMException('full', 'QuotaExceededError');
    set.call(this, k, v);
  });
}

describe('a conversation that does not fit', () => {
  it('in a full storage, leaves what was saved as it was', () => {
    saveChat(chat('a'));
    saveChat(chat('b'));
    const before = localStorage.getItem(KEY)!;
    quota(before.length);
    expect(saveChat(chat('c', 'y'.repeat(before.length)))).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBe(before);
  });

  it('with the rest in it, takes the place of the oldest', () => {
    for (const id of ['a', 'b']) saveChat(chat(id));
    quota(localStorage.getItem(KEY)!.length + 10);
    expect(saveChat(chat('c'))).toMatchObject({ id: 'c' });
    expect(listChats().map((c) => c.id)).toEqual(['c', 'b']);
  });

  it('over the most kept, neither it nor the rest go', () => {
    const { rev } = saveChat(chat('a', 'short'))!;
    saveChat(chat('b'));
    const before = localStorage.getItem(KEY);
    expect(saveChat(chat('a', 'y'.repeat(MAX_CHARS), rev))).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBe(before);
  });
});

describe('one conversation open in two tabs', () => {
  it('keeps what each of them said', () => {
    const { rev } = saveChat(chat('a', 'both'))!;
    const one = saveChat(chat('a', 'one', rev))!, two = saveChat(chat('a', 'two', rev))!;
    expect(one.id).toBe('a');
    expect(two.id).not.toBe('a');
    expect(texts()).toEqual(['two', 'one']);
    // And each goes on with its own.
    expect(saveChat(chat('a', 'one more', one.rev))!.id).toBe('a');
    expect(saveChat(chat(two.id, 'two more', two.rev))!.id).toBe(two.id);
    expect(texts()).toEqual(['two more', 'one more']);
  });

  it('saved by an earlier version, it is the same one', () => {
    localStorage.setItem(KEY, JSON.stringify([chat('a', 'before')]));
    expect(saveChat(chat('a', 'after'))!.id).toBe('a');
    expect(texts()).toEqual(['after']);
  });

  it.each([['it', () => deleteChat('a')], ['all', deleteAllChats]])('deleted in the other (%s), it does not come back', (_, del) => {
    const { rev } = saveChat(chat('a'))!;
    del();
    expect(saveChat(chat('a', 'more', rev))).toBeUndefined();
    expect(listChats()).toEqual([]);
    expect(saveChat(chat('b'))!.id).toBe('b');
  });

  it('dropped to make room for others, it does', () => {
    const { rev } = saveChat(chat('a'))!;
    localStorage.setItem(KEY, JSON.stringify([chat('b')]));
    expect(saveChat(chat('a', 'more', rev))!.id).toBe('a');
    expect(texts()).toEqual(['more', 'x']);
  });
});
