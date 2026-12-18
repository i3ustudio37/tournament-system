/* eslint-disable no-restricted-syntax -- This contract test must assert the approved literal token values. */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const colors = readFileSync(
  new URL('../../ds/tokens/colors.css', import.meta.url),
  'utf8',
);

function scopeBetween(start: string, end?: string) {
  const startIndex = colors.indexOf(start);
  const endIndex = end ? colors.indexOf(end, startIndex + start.length) : colors.length;

  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);

  return colors.slice(startIndex, endIndex);
}

function tokenValue(scope: string, token: string) {
  const match = scope.match(new RegExp(`${token}:\\s*([^;]+);`));
  expect(match, `missing ${token}`).not.toBeNull();
  return match?.[1].trim();
}

describe('neutral light color token contract', () => {
  const root = scopeBetween(':root {', '[data-theme="light"]');
  const light = scopeBetween('[data-theme="light"]');

  it('uses the approved neutral brand and ramp values', () => {
    expect(
      Object.fromEntries(
        [
          '--brand-ink',
          '--n-50',
          '--n-100',
          '--n-200',
          '--n-300',
          '--n-400',
          '--n-500',
          '--n-600',
          '--n-700',
          '--n-800',
          '--n-900',
          '--n-950',
        ].map((token) => [token, tokenValue(root, token)]),
      ),
    ).toEqual({
      '--brand-ink': '#1A1A19',
      '--n-50': '#F6F6F5',
      '--n-100': '#EDEDEC',
      '--n-200': '#DCDCDA',
      '--n-300': '#C0C0BE',
      '--n-400': '#9C9C99',
      '--n-500': '#767674',
      '--n-600': '#575755',
      '--n-700': '#3D3D3B',
      '--n-800': '#2A2A28',
      '--n-900': '#1A1A19',
      '--n-950': '#0E0E0D',
    });
  });

  it('keeps the unused dark aliases neutral instead of half-migrated', () => {
    expect(
      Object.fromEntries(
        [
          '--surface',
          '--surface-2',
          '--surface-3',
          '--surface-inset',
          '--text',
          '--text-muted',
          '--text-subtle',
          '--text-inverse',
          '--overlay',
        ].map((token) => [token, tokenValue(root, token)]),
      ),
    ).toEqual({
      '--surface': '#1F1F1E',
      '--surface-2': '#272726',
      '--surface-3': '#333331',
      '--surface-inset': '#141413',
      '--text': '#F6F6F5',
      '--text-muted': '#ABABA8',
      '--text-subtle': '#82827F',
      '--text-inverse': '#1A1A19',
      '--overlay': 'rgba(8,8,7,0.66)',
    });
  });

  it('uses the approved light aliases and accessible text colors', () => {
    expect(
      Object.fromEntries(
        [
          '--surface-2',
          '--surface-3',
          '--surface-inset',
          '--border',
          '--border-strong',
          '--text',
          '--text-muted',
          '--text-subtle',
          '--warning',
          '--overlay',
          '--grid-line',
        ].map((token) => [token, tokenValue(light, token)]),
      ),
    ).toEqual({
      '--surface-2': '#F6F6F5',
      '--surface-3': '#EDEDEC',
      '--surface-inset': '#F0F0EE',
      '--border': 'rgba(26,26,25,0.12)',
      '--border-strong': 'rgba(26,26,25,0.22)',
      '--text': '#1A1A19',
      '--text-muted': '#575755',
      '--text-subtle': '#6E6E6C',
      '--warning': 'var(--amber-700)',
      '--overlay': 'rgba(26,26,25,0.42)',
      '--grid-line': 'rgba(26,26,25,0.08)',
    });
    expect(tokenValue(root, '--amber-700')).toBe('#8A5A17');
    expect(colors).toContain('4.7:1');
    expect(colors).toContain('5.5:1');
  });
});
