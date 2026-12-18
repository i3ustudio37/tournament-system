// @vitest-environment jsdom
import { icons } from 'lucide-react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, expectTypeOf, it, vi } from 'vitest';
import { glyphs, Icon, type GlyphName } from '@/ds';
import type { GlyphName as IconGlyphName, IconProps } from './Icon';

function renderIcon(props: IconProps) {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<Icon {...props} />);
  return host;
}

it('keeps the prefixed icon type aligned with the geometry data', () => {
  expectTypeOf<IconGlyphName>().toEqualTypeOf<`5071-${GlyphName}`>();
});

it.each(Object.entries(glyphs))('renders the geometry for 5071-%s', (name, { elements }) => {
  const svg = renderIcon({ name: `5071-${name}` }).querySelector('svg')!;
  expect(svg.querySelectorAll('path, circle, rect, line, polyline')).toHaveLength(elements.length);
});

it('sets the SVG stroke defaults and only skews tab geometry', () => {
  const svg = renderIcon({ name: '5071-tab-now', size: 24, className: 'tab', style: { opacity: 0.5 } }).querySelector('svg')!;
  expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
  expect(svg.getAttribute('width')).toBe('24');
  expect(svg.getAttribute('height')).toBe('24');
  expect(svg.getAttribute('fill')).toBe('none');
  expect(svg.getAttribute('stroke')).toBe('currentColor');
  expect(svg.getAttribute('stroke-width')).toBe('2');
  expect(svg.getAttribute('stroke-linecap')).toBe('butt');
  expect(svg.getAttribute('stroke-linejoin')).toBe('miter');
  expect(svg.getAttribute('stroke-miterlimit')).toBe('4');
  expect(svg.getAttribute('aria-hidden')).toBe('true');
  expect(svg.classList.contains('tab')).toBe(true);
  expect(svg.style.display).toBe('block');
  expect(svg.style.flex).toBe('0 0 auto');
  expect(svg.style.opacity).toBe('0.5');
  expect(svg.querySelector('g')?.getAttribute('transform')).toBe('translate(12 12) skewX(-10) translate(-12 -12)');
  expect(renderIcon({ name: '5071-plus' }).querySelector('g')).toBeNull();
});

it('supports a stroke width override and uses 2.4 for selected 5071 icons', () => {
  const name = '5071-tab-now';
  expect(renderIcon({ name, strokeWidth: 3 }).querySelector('svg')?.getAttribute('stroke-width')).toBe('3');
  expect(renderIcon({ name, strokeWidth: 3, selected: true }).querySelector('svg')?.getAttribute('stroke-width')).toBe('2.4');
});

it('sets the color inherited by the solid gold crown', () => {
  const svg = renderIcon({ name: '5071-crown', color: '#D39E23' }).querySelector('svg')!;
  expect(svg.getAttribute('style')).toContain('color:#D39E23');
  expect(svg.getAttribute('stroke')).toBe('#D39E23');
  expect(svg.querySelector('path')?.getAttribute('fill')).toBe('currentColor');
  expect(svg.querySelector('path')?.getAttribute('stroke')).toBe('none');
});

it('reserves an empty box for an unknown 5071 name and warns outside production', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const host = renderIcon({ name: '5071-xxx', size: 22 });
    const box = host.querySelector('span')!;
    expect(host.querySelector('svg')).toBeNull();
    expect(box.getAttribute('aria-hidden')).toBe('true');
    expect(box.style.width).toBe('22px');
    expect(box.style.height).toBe('22px');
    expect(warn).toHaveBeenCalledWith('[ds/Icon] unknown 5071 icon "5071-xxx"');
  } finally {
    warn.mockRestore();
  }
});

it('renders the same Lucide plus markup without a prefix', () => {
  const Plus = icons.Plus;
  const legacy = renderToStaticMarkup(
    <Plus size={20} strokeWidth={2} color="currentColor" aria-hidden="true" style={{ display: 'block', flex: '0 0 auto' }} />,
  );
  expect(renderToStaticMarkup(<Icon name="plus" selected />)).toBe(legacy);
});
