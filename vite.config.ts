import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  // .cache holds a publish worktree with its own copy of the tests.
  test: { testTimeout: 60000, exclude: ['**/node_modules/**', '.cache/**'] },
});
