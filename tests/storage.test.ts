import { afterEach, describe, expect, it, vi } from 'vitest';
import { forget, readStored, store } from '../src/ui/storage';

/** The browser with its storage blocked for the site: just naming it throws. */
const block = () => Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

describe('browser storage', () => {
  afterEach(() => {
    if (was) Object.defineProperty(globalThis, 'localStorage', was);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it('full or blocked, saving goes on without it', () => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'kept', setItem: () => { throw new Error('QuotaExceededError'); } } });
    expect(store('a', 'b')).toBe(false);
    expect(readStored('a')).toBe('kept');
    block();
    expect(store('a', 'b')).toBe(false);
    expect(() => forget('a')).not.toThrow();
    expect(readStored('a')).toBeNull();
  });

  it('tells what it could keep', () => {
    const kept = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } } });
    expect(store('a', 'b')).toBe(true);
    expect(readStored('a')).toBe('b');
    forget('a');
    expect(readStored('a')).toBeNull();
  });

  it('blocked, what reads it as the page loads still loads', async () => {
    block();
    vi.resetModules();
    expect((await import('../src/ui/i18n')).default.t('doctor.knocks')).toBeTruthy();
    await expect(import('../src/ui/precision')).resolves.toBeDefined();
  });
});
