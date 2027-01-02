import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const text = (path: string) => new TextDecoder().decode(readFileSync(new URL(path, import.meta.url)));
/** The file as Cloudflare reads it: under each address, the headers indented below it. */
const rules = () => {
  const rules: Record<string, Record<string, string>> = {};
  let at = '';
  for (const line of text('../public/_headers').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (!/^\s/.test(line)) { at = line.trim(); rules[at] = {}; continue; }
    const [name, ...value] = line.trim().split(': ');
    rules[at][name] = value.join(': ');
  }
  return rules;
};

/**
 * The chat reaches its providers, and the page nobody else; the code of the site and its WebAssembly run,
 * Cloudflare's visit counter too, and nothing written into the page. Whatever is added here is something more that the page may do.
 */
it('every page and file of the published site comes with the whole policy, and with nothing else', () => {
  const openRouter = new URL(/const OPENROUTER = '(.*)'/.exec(text('../src/ui/chat/providers.ts'))![1]).origin;
  expect(rules()).toEqual({
    '/*': {
      'Content-Security-Policy': [
        "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com", "worker-src 'self'", "style-src 'self'", "img-src 'self'",
        `connect-src 'self' https://api.anthropic.com ${openRouter}`, "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
      ].join('; '),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    },
  });
});
