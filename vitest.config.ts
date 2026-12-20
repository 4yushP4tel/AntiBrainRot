import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

// Fixed time zone so midnight/DST tests are deterministic on every machine.
process.env.TZ = 'America/New_York';

export default defineConfig({
  plugins: [WxtVitest()],
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['lib/**/*.ts'],
      reporter: ['text', 'html'],
      // The pure core must stay (almost) fully covered.
      thresholds: {
        'lib/core/**/*.ts': { branches: 95, functions: 95, lines: 95, statements: 95 },
      },
    },
  },
});
