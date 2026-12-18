/**
 * Open-redirect guard.
 *
 * The hostile cases below are the reason this function exists, so they are
 * written out one by one rather than folded into a loop over a list: when one
 * of them starts failing, the report should name the exact payload that got
 * through.
 */

import { describe, expect, it } from 'vitest';

import { LOGIN_PATH, safeRedirectTarget } from './redirect';

describe('safeRedirectTarget', () => {
  describe('accepts paths on this origin', () => {
    it('takes a plain path', () => {
      expect(safeRedirectTarget('/')).toBe('/');
      expect(safeRedirectTarget('/tournaments')).toBe('/tournaments');
      expect(safeRedirectTarget('/tournaments/abc/stages/1')).toBe(
        '/tournaments/abc/stages/1',
      );
    });

    it('keeps the query string and fragment', () => {
      expect(safeRedirectTarget('/tournaments?view=grid')).toBe('/tournaments?view=grid');
      expect(safeRedirectTarget('/schedule#round-2')).toBe('/schedule#round-2');
    });

    it('allows a percent-encoded path', () => {
      expect(safeRedirectTarget('/t/%E6%B3%95%E5%BC%8F')).toBe('/t/%E6%B3%95%E5%BC%8F');
    });

    it('allows a backslash that is not in the origin position', () => {
      // `/a\b` is a path on this origin — only a leading `/\` is dangerous.
      expect(safeRedirectTarget('/a\\b')).toBe('/a\\b');
    });
  });

  describe('rejects anything that could leave this origin', () => {
    it('rejects an absolute URL', () => {
      expect(safeRedirectTarget('https://evil.example')).toBeNull();
      expect(safeRedirectTarget('http://evil.example/login')).toBeNull();
      expect(safeRedirectTarget('HTTPS://evil.example')).toBeNull();
    });

    it('rejects a non-http scheme', () => {
      expect(safeRedirectTarget('javascript:alert(1)')).toBeNull();
      expect(safeRedirectTarget('mailto:someone@evil.example')).toBeNull();
      expect(safeRedirectTarget('data:text/html,<h1>hi</h1>')).toBeNull();
    });

    it('rejects a scheme-relative URL', () => {
      // The classic bypass: starts with `/`, but a browser resolves it against
      // the current scheme and lands on another host.
      expect(safeRedirectTarget('//evil.example')).toBeNull();
      expect(safeRedirectTarget('//evil.example/login')).toBeNull();
    });

    it('rejects a backslash-smuggled scheme-relative URL', () => {
      // Browsers normalise `\` to `/` in the authority position.
      expect(safeRedirectTarget('/\\evil.example')).toBeNull();
      expect(safeRedirectTarget('/\\/evil.example')).toBeNull();
      expect(safeRedirectTarget('/\\\\evil.example')).toBeNull();
    });

    it('rejects control characters browsers strip before resolving', () => {
      // Each of these becomes `//evil.example` once the browser removes the
      // stripped character, so a leading-slash check alone would pass them.
      expect(safeRedirectTarget('/\t/evil.example')).toBeNull();
      expect(safeRedirectTarget('/\n/evil.example')).toBeNull();
      expect(safeRedirectTarget('/\r/evil.example')).toBeNull();
      expect(safeRedirectTarget('/\x00/evil.example')).toBeNull();
      expect(safeRedirectTarget('/ok\r\nSet-Cookie: a=b')).toBeNull();
    });

    it('rejects a bare or relative path', () => {
      expect(safeRedirectTarget('evil.example')).toBeNull();
      expect(safeRedirectTarget('../admin')).toBeNull();
      expect(safeRedirectTarget('')).toBeNull();
    });
  });

  describe('rejects values that are not a single path string', () => {
    it('rejects non-strings', () => {
      // `?redirectTo=a&redirectTo=b` arrives as an array.
      expect(safeRedirectTarget(['/a', '/b'])).toBeNull();
      expect(safeRedirectTarget(undefined)).toBeNull();
      expect(safeRedirectTarget(null)).toBeNull();
      expect(safeRedirectTarget(42)).toBeNull();
      expect(safeRedirectTarget({ toString: () => '/admin' })).toBeNull();
    });

    it('rejects an over-long path', () => {
      expect(safeRedirectTarget(`/${'a'.repeat(2048)}`)).toBeNull();
      expect(safeRedirectTarget(`/${'a'.repeat(2046)}`)).not.toBeNull();
    });
  });

  describe('refuses to bounce back to the login page', () => {
    it('rejects the login path and anything under it', () => {
      expect(safeRedirectTarget(LOGIN_PATH)).toBeNull();
      expect(safeRedirectTarget('/login?redirectTo=%2F')).toBeNull();
      expect(safeRedirectTarget('/login/reset')).toBeNull();
    });
  });
});
