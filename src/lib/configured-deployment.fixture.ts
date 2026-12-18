import { vi } from 'vitest';

// Exercise a configured deployment in both trees, including an otherwise unconfigured export.
vi.mock('@/lib/deployment', async importOriginal => {
  const { deployment } = await importOriginal<typeof import('@/lib/deployment')>();
  return { deployment: {
    ...deployment,
    origin: deployment.origin || 'https://events.example.org',
    legacyOrigin: deployment.legacyOrigin || 'https://previous.example.org',
    appStoreUrl: deployment.appStoreUrl || 'https://apps.apple.com/example',
  } };
});
