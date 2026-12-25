import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { ShardByTime } from './tests/shardByTime.ts';

export default defineConfig({
  plugins: [react()],
  base: './',
  // .cache holds a publish worktree with its own copy of the tests.
  test: {
    // The slowest tests take over a minute on a busy machine.
    testTimeout: 240000,
    setupFiles: ['tests/rustCore.ts'],
    exclude: ['**/node_modules/**', '.cache/**'],
    sequence: { sequencer: ShardByTime },
  },
});
