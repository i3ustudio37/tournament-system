'use client';

import { deployment } from '@/lib/deployment';
import React from 'react';

/**
 * Logo — the 5071 brand mark. Renders the supplied PNG artwork
 * (never a redrawn/approximated mark).
 *
 * variant: "mark" (square) | "horizontal"
 * tone:    "white" | "ink" | "crimson"  (matches available artwork)
 *
 * Adapted for Next.js: artwork lives in `public/logo/`, so the src is a
 * root-absolute path. The design system's `base` prop (a relative path back to
 * the design-system root, needed when pages were plain static HTML) no longer
 * applies and is ignored. Default tone is `ink` because this app is light-mode.
 */
export function Logo({
  variant = 'horizontal',
  tone = 'ink',
  height,
  base, // accepted for API compatibility with the design system; unused here
  alt = deployment.logoAlt,
  style,
  className,
  ...rest
}) {
  if (!deployment.showLogo) return null;
  void base;
  const file = `logo-${variant === 'mark' ? 'mark' : 'horizontal'}-${tone}.png`;
  const h = height ?? (variant === 'mark' ? 40 : 28);
  return (
    /* Plain <img>, not next/image: fixed-height brand artwork sized by height
       alone, where the optimizer adds nothing. */
    <img
      src={`/logo/${file}`}
      alt={alt}
      className={className}
      style={{ height: h, width: 'auto', display: 'block', ...style }}
      {...rest}
    />
  );
}
