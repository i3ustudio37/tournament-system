import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';

describe('site-wide browser permissions', () => {
  it('allows the same-origin QR camera and disables only microphone and geolocation', async () => {
    const rules = await nextConfig.headers!();
    const headers = rules.find((rule) => rule.source === '/(.*)')?.headers;
    expect(headers?.filter((header) => header.key.toLowerCase() === 'permissions-policy')).toEqual([
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
    ]);
  });
});
