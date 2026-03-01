import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    coverage: {
      exclude: [
        'src/index.ts',
        'src/cli/**',
        'src/queue/backends/redis.ts',
      ],
    },
  },
});
