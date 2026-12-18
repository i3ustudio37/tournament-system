import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import postcss, { type AtRule, type Declaration, type Node, type Root, type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const scope = ['src/app/(board)', 'src/app/(app)', 'src/components', 'src/ds'];
const fadeProperties = new Set(['opacity', 'color', 'background-color', 'border-color', 'box-shadow', 'fill', 'stroke']);
const moving = /^(?:all|transform|translate|rotate|scale|(?:min-|max-)?(?:width|height|inline-size|block-size)|clip-path|inset(?:-.+)?|top|right|bottom|left|margin(?:-.+)?|padding(?:-.+)?|grid-template-rows)$/;
const zeroReducedTime = /^(?:0(?:ms|s)?|var\(--dur-(?:fast|base|slow)\))$/;
const duration = /^(?:[\d.]+(?:ms|s)|var\(--dur-[\w-]+\))$/;
const heldHighlights = new Set(['pollHighlightReduced', 'callRowHighlight', 'rowSuccessReduced', 'announcementHighlightReduced']);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
}

function reduced(node: Node): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type !== 'atrule') continue;
    const query = parent as AtRule;
    if (query.name === 'media' && query.params.includes('prefers-reduced-motion: reduce')) return true;
  }
  return false;
}

function transitionParts(value: string) {
  return postcss.list.comma(value).map(entry => postcss.list.space(entry));
}

function fadeTransition(value: string, location: string) {
  if (!value.includes('--dur-fade-')) return;
  for (const [property] of transitionParts(value)) expect(fadeProperties.has(property), location).toBe(true);
}

function keyframes(css: Root) {
  const frames = new Map<string, string[]>();
  css.walkAtRules('keyframes', frame => {
    const properties: string[] = [];
    frame.walkDecls(decl => { properties.push(decl.prop); });
    frames.set(frame.params, properties);
  });
  return frames;
}

function checkAnimations(css: Root, globalFrames = new Map<string, string[]>()) {
  const frames = keyframes(css);
  const overrides: Declaration[] = [];
  css.walkDecls(/^animation(?:-.+)?$/, decl => {
    if (!reduced(decl)) return;
    if (decl.important && decl.prop === 'animation') overrides.push(decl);
    if (decl.value === 'none') return;
    expect(decl.prop, decl.toString()).toBe('animation');
    expect(decl.important, decl.toString()).toBe(true);
    for (const entry of postcss.list.comma(decl.value)) {
      const parts = postcss.list.space(entry);
      const name = parts[0];
      const globalName = /^global\((.+)\)$/.exec(name)?.[1];
      const properties = globalName ? globalFrames.get(globalName) : frames.get(name);
      expect(properties?.length, entry).toBeGreaterThan(0);
      expect(properties?.every(property => fadeProperties.has(property)), entry).toBe(true);
      expect(parts, entry).not.toContain('infinite');
      expect(parts, entry).toContain('120ms');
      expect(parts, entry).toContain(heldHighlights.has(name) ? '300ms' : '0s');
      expect(parts, entry).toContain('1');
      expect(parts.some(part => /^(?:ease|linear|steps\(|cubic-bezier\(|var\(--ease-)/.test(part)), entry).toBe(true);
      expect(parts.some(part => ['both', 'forwards', 'backwards', 'none'].includes(part)), entry).toBe(true);
    }
  });
  // A normal !important animation can beat the global reduced-motion reset.
  css.walkDecls('animation', decl => {
    if (reduced(decl) || !decl.important || decl.value === 'none') return;
    for (const selector of (decl.parent as Rule).selectors) {
      expect(overrides.some(override =>
        (override.parent as Rule).selectors.includes(selector) &&
        (override.source?.start?.offset ?? -1) > (decl.source?.start?.offset ?? 0)),
      `${selector} { ${decl} }`).toBe(true);
    }
  });
}

function moves([property, ...options]: string[]) {
  const time = options.find(option => duration.test(option));
  return (moving.test(property) || duration.test(property)) && !zeroReducedTime.test(time ?? (duration.test(property) ? property : ''));
}

function checkMovingTransitions(css: Root) {
  const overrides: Declaration[] = [];
  css.walkDecls('transition', decl => {
    if (reduced(decl)) {
      expect(transitionParts(decl.value).some(moves), decl.toString()).toBe(false);
      overrides.push(decl);
    }
  });
  css.walkDecls('transition', decl => {
    if (reduced(decl) || !transitionParts(decl.value).some(moves)) return;
    for (const selector of (decl.parent as Rule).selectors) {
      expect(overrides.some(override =>
        (override.parent as Rule).selectors.includes(selector) &&
        (!decl.important || override.important) &&
        (override.source?.start?.offset ?? -1) > (decl.source?.start?.offset ?? 0)),
      `${selector} { ${decl} }`).toBe(true);
    }
  });
  // Longhands can independently replace the shorthand's property or duration.
  css.walkDecls('transition-property', decl => {
    expect(postcss.list.comma(decl.value).some(property => moving.test(property)), decl.toString()).toBe(false);
  });
}

const sourceFiles = scope.flatMap(files);
const scripts = sourceFiles.filter(file => /\.[jt]sx?$/.test(file));
const styles = sourceFiles.filter(file => file.endsWith('.css')).map(path => postcss.parse(readFileSync(path, 'utf8'), { from: path }));
const base = styles.find(css => css.source?.input.file?.endsWith('/src/ds/tokens/base.css'))!;

describe('organizer, board and shared reduced motion (issue 412 M1)', () => {
  it('reserves fade tokens for color and opacity CSS and inline transitions', () => {
    for (const css of styles) css.walkDecls(/^transition(?:-.+)?$/, decl => {
      if (!decl.value.includes('--dur-fade-')) return;
      expect(decl.prop, decl.toString()).toBe('transition');
      fadeTransition(decl.value, decl.toString());
    });
    for (const path of scripts) {
      const source = readFileSync(path, 'utf8');
      for (const [, value] of source.matchAll(/['"`]([^'"`\r\n]*--dur-fade-[^'"`\r\n]*)['"`]/g)) fadeTransition(value, `${path}: ${value}`);
    }
  });

  it('opts in only finite color or opacity keyframes with a complete important shorthand', () => {
    const globalFrames = keyframes(base);
    for (const css of styles) checkAnimations(css, globalFrames);
  });

  it('reduces moving CSS and inline transitions to zero or drops moving properties completely', () => {
    for (const css of styles) checkMovingTransitions(css);
    for (const path of scripts) {
      const source = readFileSync(path, 'utf8');
      for (const [, value] of source.matchAll(/\btransition\s*:\s*['"`]([^'"`\r\n]+)['"`]/g)) {
        expect(transitionParts(value).some(moves), `${path}: ${value}`).toBe(false);
      }
    }
  });

  it('rejects a moving fade token, a moving or repeating animation, and an unsuppressed transition', () => {
    const parseReduced = (declaration: string) => postcss.parse(`
      @keyframes move { to { transform: scale(2); } }
      @keyframes fade { to { opacity: 1; } }
      @media (prefers-reduced-motion: reduce) { .bad { ${declaration} } }
    `);
    expect(() => fadeTransition('opacity var(--dur-fade-fast), transform 0ms', '.bad')).toThrow();
    expect(() => checkAnimations(parseReduced('animation: move 120ms ease 0s 1 both !important;'))).toThrow();
    expect(() => checkAnimations(parseReduced('animation: fade 120ms ease 0s infinite both !important;'))).toThrow();
    expect(() => checkAnimations(parseReduced('animation: fade 120ms ease 0s 1 both;'))).toThrow();
    expect(() => checkMovingTransitions(postcss.parse('.bad { transition: width 150ms; }'))).toThrow();
    expect(() => checkMovingTransitions(parseReduced('transition: clip-path 150ms;'))).toThrow();
    expect(() => checkMovingTransitions(postcss.parse('.good { transition: transform var(--dur-fast); }'))).not.toThrow();
  });
});
