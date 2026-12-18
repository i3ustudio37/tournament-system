import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import postcss, { type AtRule, type Node, type Declaration, type Root, type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
const read = (file: string) => readFileSync(file, 'utf8');
const styles = files('src/app/p').filter(file => file.endsWith('.css'));
const reduced = (node: Node): boolean => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === 'atrule') {
      const query = parent as AtRule;
      if (query.name === 'media' && query.params.includes('prefers-reduced-motion: reduce')) return true;
    }
  }
  return false;
};
const colors = new Set(['opacity', 'color', 'background-color', 'border-color', 'box-shadow', 'fill', 'stroke']);
const moving = /^(?:transform|(?:min-|max-)?(?:width|height|inline-size|block-size)|clip-path|all|inset(?:-.+)?|top|right|bottom|left|translate|rotate|scale|margin(?:-.+)?|padding(?:-.+)?)$/;
function fadeTransitions(css: Root) {
  css.walkDecls(/^transition(?:-duration)?$/, decl => {
    if (!decl.value.includes('--dur-fade-')) return;
    expect(decl.prop, decl.toString()).toBe('transition');
    for (const part of postcss.list.comma(decl.value)) {
      expect(colors.has(part.trim().split(/\s+/)[0]), decl.toString()).toBe(true);
    }
  });
}
function optIns(css: Root) {
  const frames = new Map<string, string[]>();
  css.walkAtRules('keyframes', frame => {
    const props: string[] = [];
    frame.walkDecls(decl => { props.push(decl.prop); });
    frames.set(frame.params, props);
  });
  css.walkDecls(/^animation(?:-.+)?$/, decl => {
    if (!reduced(decl) || !decl.important || decl.value === 'none') return;
    expect(decl.prop).toBe('animation');
    for (const animation of postcss.list.comma(decl.value)) {
      const parts = postcss.list.space(animation);
      const props = frames.get(parts[0]);
      expect(props, animation).toBeDefined();
      expect(props!.length).toBeGreaterThan(0);
      expect(props!.every(prop => colors.has(prop)), animation).toBe(true);
      expect(parts).not.toContain('infinite');
      expect(parts).toContain(parts[0] === 'match-highlight-reduce' ? '420ms' : '120ms');
      expect(parts).toContain('0s');
      expect(parts).toContain('1');
      expect(parts.some(part => ['both', 'forwards', 'backwards', 'none'].includes(part)), animation).toBe(true);
      expect(parts.some(part => /^(?:ease|linear|steps\(|cubic-bezier\(|var\(--ease-)/.test(part)), animation).toBe(true);
    }
  });
}
function fixedMotion(css: Root) {
  const overrides: Declaration[] = [];
  css.walkDecls('transition', decl => { if (reduced(decl)) overrides.push(decl); });
  css.walkDecls('transition', decl => {
    if (reduced(decl) || !/\b\d*\.?\d+m?s\b/.test(decl.value.replace(/var\([^)]*\)/g, ''))) return;
    const properties = postcss.list.comma(decl.value).map(part => part.trim().split(/\s+/)[0]);
    if (!properties.some(prop => moving.test(prop))) return;
    const selectors = (decl.parent as Rule).selectors;
    for (const selector of selectors) {
      expect(overrides.some(override => (override.parent as Rule).selectors.includes(selector) && override.value === 'none'), decl.toString()).toBe(true);
    }
  });
}

describe('public reduced motion boundaries (issue 412 P1)', () => {
  it('(a) reserves fade tokens for color and opacity transitions', () => {
    for (const file of styles) fadeTransitions(postcss.parse(read(file), { from: file }));
  });
  it('(b) opts in only finite color/opacity keyframes with a complete important shorthand', () => {
    for (const file of styles) optIns(postcss.parse(read(file), { from: file }));
  });
  it('(c) preserves global motion suppression and fade token values', () => {
    const globals = postcss.parse(read('src/app/globals.css'));
    let suppressed = false;
    globals.walkDecls('animation', decl => { if (reduced(decl) && decl.value === 'none' && decl.important) suppressed = true; });
    expect(suppressed).toBe(true);
    const tokens = postcss.parse(read('src/ds/tokens/elevation.css'));
    for (const speed of ['fast', 'base', 'slow']) {
      const declarations: Declaration[] = [];
      tokens.walkDecls(`--dur-${speed}`, decl => { if (reduced(decl)) declarations.push(decl); });
      expect(declarations.map(decl => decl.value)).toEqual(['0ms']);
      const fades: Declaration[] = [];
      tokens.walkDecls(`--dur-fade-${speed}`, decl => { fades.push(decl); });
      expect(fades.filter(reduced).map(decl => decl.value)).toEqual(['120ms']);
      expect(fades.filter(decl => !reduced(decl)).map(decl => decl.value)).toEqual([`var(--dur-${speed})`]);
    }
  });
  it('(d) suppresses each hardcoded moving CSS transition in the same module', () => {
    for (const file of styles) fixedMotion(postcss.parse(read(file), { from: file }));
  });
  it('rejects representative regressions in each CSS scanner', () => {
    expect(() => fadeTransitions(postcss.parse('.bad { transition: transform var(--dur-fade-fast) ease; }'))).toThrow();
    expect(() => optIns(postcss.parse('@keyframes bad { to { transform: scale(2); } } @media (prefers-reduced-motion: reduce) { .bad { animation: bad 120ms ease 0s 1 both !important; } }'))).toThrow();
    expect(() => optIns(postcss.parse('@keyframes bad { to { opacity: 1; } } @media (prefers-reduced-motion: reduce) { .bad { animation: bad 120ms ease 0s 1 !important; } }'))).toThrow();
    expect(() => optIns(postcss.parse('@keyframes bad { to { opacity: 1; } } @media (prefers-reduced-motion: reduce) { .bad { animation: bad 120ms ease 0s infinite both !important; } }'))).toThrow();
    expect(() => fixedMotion(postcss.parse('.bad { transition: transform 220ms ease; }'))).toThrow();
  });
});
