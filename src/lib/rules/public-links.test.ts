import { describe, expect, it } from 'vitest';

import { safeMailtoHref, safeRegistrationHref } from './public-links';

describe('safeRegistrationHref', () => {
  it('returns the normalised https href', () => {
    expect(safeRegistrationHref('https://forms.example.com/a?b=1')).toBe('https://forms.example.com/a?b=1');
    expect(safeRegistrationHref('https://Example.COM')).toBe('https://example.com/');
  });

  it.each([
    null,
    'http://example.com',
    'javascript:alert(1)',
    'https://user@example.com',
    'https://a:b@example.com',
    'https://example.com/"><script>',
    'https://example.com/‮exe',
    'https:\\\\example.com',
    ' https://example.com',
    'data:text/html,hi',
  ])('refuses %j', (value) => {
    expect(safeRegistrationHref(value)).toBeNull();
  });
});

describe('safeMailtoHref', () => {
  it('links a plain address', () => {
    expect(safeMailtoHref('a.b+c@example.com.tw')).toBe('mailto:a.b+c@example.com.tw');
  });

  it.each([
    null,
    'a@example.com?bcc=x@evil.com',
    'a@example.com&subject=x',
    'a%40b@example.com',
    'a b@example.com',
    'a@example',
    `${'a'.repeat(120)}@example.com`,
  ])('refuses %j', (value) => {
    expect(safeMailtoHref(value)).toBeNull();
  });
});
