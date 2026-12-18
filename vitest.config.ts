import { configDefaults, defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  // The App's tsconfig extends expo's, which is not installed for the web checkout;
  // its pure model files only need plain TypeScript stripping. `tsconfig: false` is read by
  // the transformer but missing from Vite's OxcOptions typing, hence the cast.
  oxc: { tsconfig: false } as never,
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // The participant App's pure model files import the public contract by this alias.
      '@contract': fileURLToPath(new URL('./src/lib/public/contract', import.meta.url)),
      '@participant': fileURLToPath(new URL('./src/participant', import.meta.url)),
    },
  },
  test: {
    // The engine is pure TypeScript with no DOM, so the fast default env is
    // right. Phone shell component tests opt into jsdom per file.
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: [
            'opensource/**/*.test.{ts,tsx}',
            'scripts/oss/**/*.test.mjs',
            'scripts/demo/**/*.test.ts',
            'src/lib/**/*.test.ts',
            'src/app/p/**/*.test.{ts,tsx}',
            'src/ds/**/*.test.{ts,tsx}',
            'supabase/functions/**/*.test.ts',
          ],
          exclude: [...configDefaults.exclude, '**/*.perf.test.ts'],
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: 'perf',
          include: ['src/lib/**/*.perf.test.ts'],
          exclude: [...configDefaults.exclude],
          fileParallelism: false,
          // Run wall-clock assertions after all unit test modules finish.
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
