// The one Node API the tests use (@types/node is only for scripts/).
declare module 'node:fs' {
  export function readFileSync(path: URL | string): Uint8Array<ArrayBuffer>;
}
