import { defineConfig } from 'vitest/config'
export default defineConfig({
  // The files share one database and one scanner, so they run one after another.
  test: { fileParallelism: false, testTimeout: 30_000, hookTimeout: 30_000 },
})
