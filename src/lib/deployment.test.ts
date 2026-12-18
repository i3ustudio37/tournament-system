import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

it.each(['https://host.test', 'http://localhost:3000', 'http://127.0.0.1:8080'])('accepts canonical origin %s', async origin => {
  vi.stubEnv('NEXT_PUBLIC_SITE_ORIGIN', origin + '/');
  expect((await import('./deployment')).deployment.origin).toBe(origin);
});

it.each(['http://host.test', 'http://localhost.test', 'http://127.1', 'http://127.0.0.2',
  'https://user:pass@host.test', 'https://host.test/?', 'https://host.test/#', 'https://host.test/path',
  'https://host.test/..', 'https://host.test//', 'https://HOST.test', 'https://host.test:443', 'bad'])
  ('rejects invalid origin %s at module load', async origin => {
    vi.stubEnv('NEXT_PUBLIC_SITE_ORIGIN', origin);
    await expect(import('./deployment')).rejects.toThrow('NEXT_PUBLIC_SITE_ORIGIN');
  });

it('warns only on a production deployment missing its origin', async () => {
  vi.stubEnv('NEXT_PUBLIC_SITE_ORIGIN', '');
  vi.stubEnv('NODE_ENV', 'production');
  expect((await import('./deployment')).deployment.missingOriginWarning).toBe(true);
  vi.resetModules();
  vi.stubEnv('NODE_ENV', 'development');
  expect((await import('./deployment')).deployment.missingOriginWarning).toBe(false);
});

it.each([
  ['production', '', false], ['development', '', false],
  ['production', 'true', true], ['development', 'true', true], ['development', '1', false],
] as const)('controls specimens explicitly in %s with flag "%s"', async (mode, value, expected) => {
  vi.stubEnv('NODE_ENV', mode);
  vi.stubEnv('ENABLE_STYLE_CHECK', value);
  expect((await import('./deployment')).deployment.styleCheck).toBe(expected);
});
