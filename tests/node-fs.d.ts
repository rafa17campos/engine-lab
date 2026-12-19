// The one Node API the tests use (no @types/node in this project).
declare module 'node:fs' {
  export function readFileSync(path: URL | string): Uint8Array<ArrayBuffer>;
}
