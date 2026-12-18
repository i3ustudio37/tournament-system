import '@/lib/configured-deployment.fixture';
import { SITE_ORIGIN } from '@/lib/public/site';
import { describe, expect, it } from 'vitest';

import { createIntroShare, createPublicShare } from './share';

describe('createPublicShare', () => {
  it('creates a stable printable SVG for the canonical public URL', () => {
    const first = createPublicShare('https://scores.example.test', 'spring-cup-abc234');
    const second = createPublicShare('https://scores.example.test', 'spring-cup-abc234');

    expect(first.url).toBe('https://scores.example.test/p/spring-cup-abc234');
    expect(first.svg).toBe(second.svg);
    expect(first.svg).toMatch(/^<svg\b/);
    expect(first.svg).toContain('viewBox=');
    expect(first.svg).toContain(
      '<rect width="100%" height="100%" fill="rgb(255 255 255)"/>',
    );
    expect(first.svg).toContain('<path fill="rgb(0 0 0)" d="M4 4');
  });

  it('exposes that same SVG as a downloadable asset', () => {
    const share = createPublicShare('https://scores.example.test', 'spring-cup-abc234');
    const prefix = 'data:image/svg+xml;charset=utf-8,';

    expect(share.downloadName).toBe('spring-cup-abc234-qr.svg');
    expect(share.downloadHref.startsWith(prefix)).toBe(true);
    expect(decodeURIComponent(share.downloadHref.slice(prefix.length))).toBe(share.svg);
  });
});

describe('createIntroShare', () => {
  it('uses the official origin and encodes the introduction URL into a separate QR', () => {
    const code = 'spring-cup-abc234';
    const intro = createIntroShare(code);
    const scores = createPublicShare(`${SITE_ORIGIN}`, code);

    expect(intro.url).toBe(`${SITE_ORIGIN}/p/spring-cup-abc234/intro`);
    expect(intro.downloadName).toBe('spring-cup-abc234-intro-qr.svg');
    expect(decodeURIComponent(intro.downloadHref.split(',')[1])).toBe(intro.svg);
    expect(intro.svg).not.toBe(scores.svg);
    expect(scores.downloadName).toBe('spring-cup-abc234-qr.svg');
  });
});
