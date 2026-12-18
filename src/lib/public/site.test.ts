import { describe, expect, it } from 'vitest';
import { deployment } from '../deployment';
import { LEGACY_SITE_HOST, shareOrigin, SITE_HOST, SITE_HOSTS } from './site';

const origins = [
  `https://${SITE_HOST}`,
  `https://${LEGACY_SITE_HOST}`,
  'https://tournament-git-main-team.vercel.app',
  'https://preview-abc.vercel.app',
  'http://localhost:3100',
];

describe('shareOrigin', () => {
  it.each(origins)('production uses the canonical origin from %s', (origin) => {
    expect(`${shareOrigin(origin, 'production')}/p/abc123`).toBe(`${deployment.origin || origin}/p/abc123`);
  });
  describe.each(['preview', 'development', undefined])('deployment %s', (deployEnv) => {
    it.each(origins)('preserves %s', (origin) => {
      expect(shareOrigin(origin, deployEnv)).toBe(deployment.usePreviewOrigin ? origin : deployment.origin || origin);
    });
  });
  it('lists exactly the current and legacy hosts', () => {
    expect(SITE_HOSTS).toEqual([deployment.origin, deployment.legacyOrigin].filter(Boolean).map(value => new URL(value).host));
  });
});
