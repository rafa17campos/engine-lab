import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const text = (path: string) => new TextDecoder().decode(readFileSync(new URL(path, import.meta.url)));

describe('headers of the published site', () => {
  const policy = Object.fromEntries(
    /Content-Security-Policy: (.*)/.exec(text('../public/_headers'))![1].split(';').map((d) => { const [name, ...values] = d.trim().split(' '); return [name, values]; }),
  );

  it('lets the chat reach its providers, and the page nobody else', () => {
    const openRouter = new URL(/const OPENROUTER = '(.*)'/.exec(text('../src/ui/chat/providers.ts'))![1]).origin;
    expect(policy['connect-src'].sort()).toEqual(["'self'", 'https://api.anthropic.com', openRouter].sort());
  });

  it('runs the code of the site and its WebAssembly, and nothing written into the page', () => {
    expect(policy['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(policy['default-src']).toEqual(["'none'"]);
  });
});
