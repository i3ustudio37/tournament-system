'use client';

import React from 'react';
import { icons } from 'lucide-react';
import { GLYPH_SLANT_TRANSFORM, glyphs } from '../../icons/glyphs';

const GLYPH_PREFIX = '5071-';

/** kebab-case / snake_case / camelCase -> PascalCase, as lucide-react exports. */
function toPascal(name) {
  return String(name)
    .replace(/[^a-zA-Z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''))
    .replace(/^(.)/, (_, c) => c.toUpperCase());
}

export function Icon({
  name = 'activity',
  size = 20,
  strokeWidth = 2,
  selected = false,
  color = 'currentColor',
  style,
  className,
  ...rest
}) {
  const custom = typeof name === 'string' && name.startsWith(GLYPH_PREFIX);
  const glyphName = custom ? name.slice(GLYPH_PREFIX.length) : '';
  const geometry = Object.hasOwn(glyphs, glyphName) ? glyphs[glyphName] : undefined;
  const LucideIcon = custom ? undefined : icons[toPascal(name)];

  if (!geometry && !LucideIcon) {
    if (process.env.NODE_ENV !== 'production') {
      console.warn(`[ds/Icon] unknown ${custom ? '5071' : 'Lucide'} icon "${name}"`);
    }
    // Reserve the layout box so an unknown name never shifts surrounding UI.
    return (
      <span
        aria-hidden="true"
        className={className}
        style={{ display: 'inline-block', width: size, height: size, flex: '0 0 auto', ...style }}
        {...rest}
      />
    );
  }

  if (geometry) {
    const shapes = geometry.elements.map(({ tag, attrs }, index) => React.createElement(tag, { ...attrs, key: index }));
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth={selected ? 2.4 : strokeWidth}
        strokeLinecap="butt"
        strokeLinejoin="miter"
        strokeMiterlimit={4}
        className={className}
        aria-hidden="true"
        style={{ display: 'block', flex: '0 0 auto', ...style, color }}
        {...rest}
      >
        {geometry.slant ? <g transform={GLYPH_SLANT_TRANSFORM}>{shapes}</g> : shapes}
      </svg>
    );
  }

  return (
    <LucideIcon
      size={size}
      strokeWidth={strokeWidth}
      color={color}
      className={className}
      aria-hidden="true"
      style={{ display: 'block', flex: '0 0 auto', ...style }}
      {...rest}
    />
  );
}
