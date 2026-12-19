import { describe, expect, it } from 'vitest';
import { MAX_AGE_DAYS, MAX_CHARS, MAX_COUNT, prune, SavedChat } from '../src/ui/chat/saved';

const chat = (id: string, updated: number, text = 'x'): SavedChat => ({
  id, title: id, updated, items: [{ kind: 'user', text }], history: { provider: 'anthropic', anthropic: [], openrouter: [] }, designs: [],
});

describe('saved chats', () => {
  const now = 1_800_000_000_000;
  it('keeps the newest first and drops old ones', () => {
    const out = prune([chat('a', now - 1000), chat('b', now), chat('old', now - (MAX_AGE_DAYS + 1) * 86_400_000)], now);
    expect(out.map((c) => c.id)).toEqual(['b', 'a']);
  });
  it('caps the count', () => {
    const out = prune(Array.from({ length: MAX_COUNT + 5 }, (_, i) => chat(`c${i}`, now - i)), now);
    expect(out.length).toBe(MAX_COUNT);
    expect(out[0].id).toBe('c0');
  });
  it('drops the oldest when over the size cap', () => {
    const big = 'y'.repeat(Math.floor(MAX_CHARS * 0.4));
    const out = prune([chat('new', now, big), chat('mid', now - 1, big), chat('oldest', now - 2, big)], now);
    expect(out.map((c) => c.id)).toEqual(['new', 'mid']);
  });
});
