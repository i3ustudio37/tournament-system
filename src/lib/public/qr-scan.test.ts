import '@/lib/configured-deployment.fixture';
import { describe, expect, it } from 'vitest';
import { SITE_HOSTS } from './site';
import { codeFromScannedText, MAX_SCANNED_TEXT_LENGTH, PRODUCTION_HOST } from './qr-scan';

const PREVIEW = { protocol: 'https:', host: 'preview-abc.vercel.app', hostname: 'preview-abc.vercel.app' };
const PROD = { protocol: 'https:', host: PRODUCTION_HOST, hostname: PRODUCTION_HOST };
const LOCAL = { protocol: 'http:', host: 'localhost:3100', hostname: 'localhost' };

describe('codeFromScannedText: accepted', () => {
  it('same-site /p/<code>, dropping query and hash, lowercasing the code', () => {
    expect(codeFromScannedText('https://preview-abc.vercel.app/p/AbC123?x=1#y', PREVIEW)).toBe('abc123');
    expect(codeFromScannedText(`https://${PRODUCTION_HOST}/p/2026-open-k3m9px`, PROD)).toBe('2026-open-k3m9px');
  });

  it('a production poster scanned on a preview host', () => {
    expect(codeFromScannedText(`https://${PRODUCTION_HOST}/p/abc123`, PREVIEW)).toBe('abc123');
  });

  it('a sub-page of the tournament opens the tournament', () => {
    expect(codeFromScannedText(`https://${PRODUCTION_HOST}/p/abc123/rules`, PROD)).toBe('abc123');
    expect(codeFromScannedText(`https://${PRODUCTION_HOST}/p/abc123/`, PROD)).toBe('abc123');
  });

  it('an uppercase scheme and host are the same site', () => {
    expect(codeFromScannedText(`HTTPS://${PRODUCTION_HOST.toUpperCase()}/P/ABC123`, PROD)).toBe('abc123');
  });

  it('a bare host/path without scheme is read as https', () => {
    expect(codeFromScannedText(`${PRODUCTION_HOST}/p/abc123`, PROD)).toBe('abc123');
  });

  it('a plain code, trimmed and lowercased', () => {
    expect(codeFromScannedText(' ABC123 ', PROD)).toBe('abc123');
    expect(codeFromScannedText('2026-open-k3m9px', PREVIEW)).toBe('2026-open-k3m9px');
  });

  it('http only on localhost, and only for the local host itself', () => {
    expect(codeFromScannedText('http://localhost:3100/p/abc123', LOCAL)).toBe('abc123');
    const loopback = { protocol: 'http:', host: '127.0.0.1:3100', hostname: '127.0.0.1' };
    expect(codeFromScannedText('http://127.0.0.1:3100/p/abc123', loopback)).toBe('abc123');
  });
});

describe('codeFromScannedText: rejected (§12.7 S-1 vectors)', () => {
  const rejects = (text: string, location = PROD) => expect(codeFromScannedText(text, location), text).toBeNull();

  it('another site, even with a /p/<code> path', () => {
    rejects('https://evil.example/p/abc123');
    rejects('https://evil.example/p/abc123', PREVIEW);
    rejects(`https://${PRODUCTION_HOST}.evil.example/p/abc123`);
    rejects(`https://evil.example/${PRODUCTION_HOST}/p/abc123`);
  });

  it('another site without a scheme', () => {
    rejects('evil.example/p/abc123');
    rejects('evil.example/p/abc123', PREVIEW);
  });

  it('userinfo in the authority', () => {
    rejects(`https://x@${PRODUCTION_HOST}/p/abc123`);
    rejects(`https://x:y@${PRODUCTION_HOST}/p/abc123`);
    rejects(`https://${PRODUCTION_HOST}@evil.example/p/abc123`);
    rejects(`x@${PRODUCTION_HOST}/p/abc123`);
  });

  it('a port other than the page origin', () => {
    rejects(`https://${PRODUCTION_HOST}:8443/p/abc123`);
    rejects('http://localhost:4000/p/abc123', LOCAL);
  });

  it('an IDN lookalike host', () => {
    rejects('https://petanque-tournament-mаnager.vercel.app/p/abc123'); // Cyrillic а
    rejects('https://xn--petanque-tournament-mnager-xyz.vercel.app/p/abc123');
  });

  it('a trailing dot on the host', () => {
    rejects(`https://${PRODUCTION_HOST}./p/abc123`);
  });

  it('backslashes', () => {
    rejects(`https://${PRODUCTION_HOST}\\p\\abc123`);
    rejects(`https://evil.example\\@${PRODUCTION_HOST}/p/abc123`);
    rejects(`https://${PRODUCTION_HOST}/p/abc123\\`);
  });

  it('percent-encoded dot segments and encoded codes (no decoding)', () => {
    rejects(`https://${PRODUCTION_HOST}/x/%2e%2e/p/abc123`);
    rejects(`https://${PRODUCTION_HOST}/x/%2E%2E/p/abc123`);
    rejects(`https://${PRODUCTION_HOST}/p/%2e%2e/abc123`);
    rejects(`https://${PRODUCTION_HOST}/p/%61bc123`);
    rejects(`https://${PRODUCTION_HOST}/x/../p/abc123`);
  });

  it('javascript: and data: and other schemes', () => {
    rejects('javascript:alert(1)');
    rejects('JavaScript://%0aalert(1)');
    rejects(`javascript://${PRODUCTION_HOST}/p/abc123`);
    rejects('data:text/html,<script>alert(1)</script>');
    rejects(`ftp://${PRODUCTION_HOST}/p/abc123`);
    rejects(`blob:https://${PRODUCTION_HOST}/p/abc123`);
  });

  it('http:// on the production host, or anywhere off localhost', () => {
    rejects(`http://${PRODUCTION_HOST}/p/abc123`);
    rejects('http://preview-abc.vercel.app/p/abc123', PREVIEW);
    const insecure = { protocol: 'http:', host: 'lan.example', hostname: 'lan.example' };
    rejects('http://lan.example/p/abc123', insecure);
    rejects(`http://${PRODUCTION_HOST}/p/abc123`, LOCAL);
  });

  it('https on a page served over http (protocol must match)', () => {
    rejects('https://localhost:3100/p/abc123', LOCAL);
  });

  it('paths that are not /p/<code>', () => {
    rejects(`https://${PRODUCTION_HOST}/`);
    rejects(`https://${PRODUCTION_HOST}/q/abc123`);
    rejects(`https://${PRODUCTION_HOST}/x/p/abc123`);
    rejects(`https://${PRODUCTION_HOST}/p/abc`);
    rejects(`https://${PRODUCTION_HOST}/p/abc_123`);
    rejects(`https://${PRODUCTION_HOST}/p/${'a'.repeat(65)}`);
    rejects(`https://${PRODUCTION_HOST}/p/abc123.x`);
    rejects(`https://${PRODUCTION_HOST}?/p/abc123`);
    rejects(`https://${PRODUCTION_HOST}#/p/abc123`);
  });

  it('whitespace or control characters inside a URL', () => {
    rejects(`https://${PRODUCTION_HOST}/p/abc\n123`);
    rejects(`https://${PRODUCTION_HOST}/p/ab\tc123`);
    rejects(`https://petanque-tournament-\tmanager.vercel.app/p/abc123`);
  });

  it('other text containing / or :', () => {
    rejects('/p/abc123');
    rejects('p/abc123');
    rejects('abc:123456');
    rejects('localhost:3100/p/abc123', LOCAL);
    rejects('abc123/');
  });

  it('plain text that is not a full code', () => {
    rejects('');
    rejects('   ');
    rejects('abc');
    rejects('abc 123456');
    rejects('ABC_123');
    rejects('a'.repeat(65));
    rejects('賽事代碼123');
  });

  it('input over 2048 characters, even a valid URL', () => {
    const long = `https://${PRODUCTION_HOST}/p/abc123?pad=${'a'.repeat(MAX_SCANNED_TEXT_LENGTH)}`;
    rejects(long);
    rejects('a'.repeat(4096));
    rejects(`${' '.repeat(MAX_SCANNED_TEXT_LENGTH)}abc123`);
    expect(codeFromScannedText(`https://${PRODUCTION_HOST}/p/abc123?pad=${'a'.repeat(1900)}`, PROD)).toBe('abc123');
  });
});


describe.each(SITE_HOSTS)('QR domain compatibility: %s', (host) => {
  it.each([
    `https://${host}/p/abc123`,
    `https://${host.toUpperCase()}/p/abc123`,
    `https://${host}:443/p/abc123`,
    `${host}/p/abc123`,
  ])('accepts %s on a preview deployment', (url) => {
    expect(codeFromScannedText(url, PREVIEW)).toBe('abc123');
  });
  it.each([
    `https://${host}.evil.com/p/abc123`,
    `https://user@${host}/p/abc123`,
    `https://${host}./p/abc123`,
    `https://${host}:8443/p/abc123`,
  ])('rejects %s', (url) => {
    expect(codeFromScannedText(url, PREVIEW)).toBeNull();
  });
});

const parentHost = PRODUCTION_HOST.split('.').slice(1).join('.');
it.each(['https://other.test/p/abc123', `https://${parentHost}/p/abc123`])('rejects an unlisted domain: %s', (url) => {
  expect(codeFromScannedText(url, PREVIEW)).toBeNull();
});
