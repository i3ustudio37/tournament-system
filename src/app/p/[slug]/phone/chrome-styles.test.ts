import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss, { type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const parse = (file: string) => postcss.parse(readFileSync(join(__dirname, file), 'utf8'));
const shell = parse('phone.module.css');
const schedule = parse('schedule/schedule.module.css');
const info = parse('info/info.module.css');
const bracket = parse('bracket/bracket.module.css');
const division = parse('division-chips.module.css');

function rule(css: ReturnType<typeof parse>, selector: string, media = 'screen') {
  const found: Rule[] = [];
  css.walkAtRules('media', (query) => {
    if (query.params === media) query.walkRules(selector, (candidate) => { found.push(candidate); });
  });
  expect(found.length, `${selector} inside ${media}`).toBeGreaterThan(0);
  return Object.fromEntries(found.flatMap(candidate => candidate.nodes.filter(node => node.type === 'decl').map(node => [node.prop, node.value])));
}

function luminance(rgb: number[]) {
  const [red, green, blue] = rgb.map(channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function hexRgb(value: string) {
  expect(value).toMatch(/^#[0-9a-f]{6}$/i);
  return [1, 3, 5].map(offset => Number.parseInt(value.slice(offset, offset + 2), 16));
}

describe('phone tab label contrast', () => {
  it('applies the 2.4 stroke to every shape on the indicator copies', () => {
    expect(rule(shell, ".tab[data-visual-selected='true'] .tabIcon")).toMatchObject({
      'stroke-width': '2.4',
      '--tab-icon-color': 'var(--accent)',
    });
  });

  it.each(['light', 'dark'])('meets WCAG AA in the %s theme', theme => {
    const tokens = new Map<string, string>();
    const colors = parse('../../../../ds/tokens/colors.css');
    const readTokens = (selector: string) => {
      colors.walkRules(selector, candidate => {
        candidate.walkDecls(/^--/, declaration => {
          tokens.set(declaration.prop, declaration.value);
        });
      });
    };
    readTokens(':root');
    if (theme === 'light') readTokens('[data-theme="light"]');

    const resolve = (value: string): string => {
      const reference = /^var\((--[\w-]+)\)$/.exec(value);
      if (!reference) return value;
      const token = tokens.get(reference[1]);
      if (token === undefined) throw new Error(`Missing color token ${reference[1]}`);
      return resolve(token);
    };

    const selected = rule(shell, ".tab[data-visual-selected='true']").color;
    const surface = hexRgb(resolve('var(--surface)'));
    const tint = /^rgba\(([^)]+)\)$/.exec(resolve('var(--accent-soft)'));
    expect(tint).not.toBeNull();
    const [red, green, blue, alpha] = tint![1].split(',').map(Number);
    const background = [red, green, blue].map((channel, index) =>
      channel * alpha + surface[index] * (1 - alpha));
    const foregroundLuminance = luminance(hexRgb(resolve(selected)));
    const backgroundLuminance = luminance(background);
    const contrast = (Math.max(foregroundLuminance, backgroundLuminance) + 0.05)
      / (Math.min(foregroundLuminance, backgroundLuminance) + 0.05);
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  });
});

describe('phone chrome collapse styles', () => {
  it('keeps chip-row padding and header tail above a persistent phone hairline', () => {
    const narrow = 'screen and (width < 40rem)';
    expect(rule(division, '.edges', narrow)).toMatchObject({
      'padding-bottom': 'calc(var(--space-2) + var(--border-w-thick))',
      'border-bottom': 'var(--capsule-hairline) solid var(--border)',
    });
    expect(rule(division, '.edges [data-edge-hint]', narrow)['padding-block']).toBe('var(--space-1)');
    expect(rule(shell, '.on.on.on:has([data-phone-division-row]) .header', narrow)['border-bottom-color']).toBe('transparent');
    expect(rule(division, '.edges')['border-bottom']).toBe('var(--border-w) solid var(--phone-filter-border)');
  });
  it('paints chrome with transforms and fades labels before halfway', () => {
    const narrow = 'screen and (width < 40rem)';
    expect(rule(shell, '.dock')['inset-inline']).toBe('0');
    expect(rule(shell, '.header', narrow).transform).toContain('--chrome-offset');
    expect(rule(shell, '.dock', narrow).transform).toContain('--chrome-progress');
    expect(rule(shell, '.tabList', narrow).transform).toContain('.3');
    expect(rule(shell, '.on.on.on', narrow)['--phone-tab-h']).toBe('3.9375rem');
  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
    expect(rule(shell, '.tabIcon', narrow).transform).toContain('9px');
    expect(rule(shell, '.tabLabel', narrow).opacity).toContain('2.5');
    expect(rule(shell, '.tab')['min-height']).toBe('var(--tap-min)');
    expect(rule(shell, '.dock').transition).toBe('none');
    expect(rule(shell, '.tab').transition).toBe('none');
    expect(rule(shell, '.header, .dock, .tab', '(prefers-reduced-motion: reduce)').transition).toBe('none');
  });

  it('uses the sticky info controls as the only division-row backdrop', () => {
    const narrow = 'screen and (width < 40rem)';
    expect(rule(shell, '.on [data-phone-division-row]::before', narrow).position).toBe('absolute');
    expect(rule(shell, '.on [data-phone-info] [data-phone-division-row]::before', narrow).content).toBe('none');
  });

  it.each([
    ['.divisionChips', schedule],
    ['.controls', info],
  ] as const)('keeps %s sticky and opaque as the header offset changes', (selector, css) => {
    expect(rule(css, selector)).toMatchObject({
      position: 'sticky', top: 'var(--phone-header-offset)', transition: selector === '.controls' ? 'none' : 'top 200ms ease',
      padding: 'var(--space-2) var(--space-4)', background: 'var(--bg)',
      'border-bottom': 'var(--border-w) solid var(--phone-filter-border)',
    });
    css.walkRules((candidate) => {
      expect(candidate.selector).not.toContain('data-collapsed');
    });
    expect(rule(css, selector, '(prefers-reduced-motion: reduce)').transition).toBe('none');
  });

  it('accounts for the taller sticky filters in anchor offsets without resizing chips', () => {
  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
    expect(rule(schedule, '.divisionChip')['min-height']).toBe('36px');
    expect(rule(schedule, '.divisionChips')['flex-shrink']).toBe('0');
    for (const css of [schedule, bracket]) {
  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
      expect(rule(css, ".body:has(> [role='group'])")['--phone-filter-h']).toBe('calc(36px + var(--space-2) * 2 + var(--border-w))');
    }
  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
    expect(rule(info, '.body')['--phone-filter-h']).toBe('calc(32px + 4px + var(--border-w) * 3 + var(--space-2) * 2)');
  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
    expect(rule(info, ".body:has(> .controls > [role='group'])")['--phone-filter-h']).toBe('calc(32px + 4px + var(--border-w) * 3 + var(--space-2) * 4 + var(--space-1) + 36px)');
    expect(rule(info, ".controls > [role='group']")).toMatchObject({ position: 'static', 'border-bottom': '0' });
    expect(rule(shell, '.on [id]')['scroll-margin-top']).toBe('calc(var(--phone-header-offset) + var(--phone-filter-h) + var(--space-4))');
  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
    expect(rule(bracket, '.body[data-fill]').height).toBe('max(320px, calc(100dvh - var(--phone-header-h) - var(--space-3) - var(--tab-bar-space)))');
    expect(rule(bracket, '.chart')).toMatchObject({ flex: '1', 'min-height': '0' });
  });
});


describe('shared screen layout', () => {
  const wide = 'screen and (width >= 40rem)';

  it('shows chrome and every tab body without a narrow-width condition', () => {
    expect(rule(shell, '.header').display).toBe('block');
    expect(rule(shell, '.dock').display).toBe('block');
    for (const css of [parse('now/now.module.css'), schedule, bracket, parse('standings/standings.module.css'), info]) {
      expect(['block', 'grid', 'flex']).toContain(rule(css, '.body').display);
      if (css === schedule || css === info) {
        // Schedule rows may be responsive; the tab body itself must stay visible.
        css.walkRules('.body', (body) => {
          if (body.parent?.type === 'atrule' && 'params' in body.parent) expect(body.parent.params).not.toContain('40rem');
        });
      } else css.walkAtRules('media', (query) => { expect(query.params).not.toContain('40rem'); });
    }
    for (const tab of ['now', 'schedule', 'bracket', 'standings', 'info']) {
      expect(rule(shell, `.on:has([data-phone-${tab}]) [id='public-panel-${tab}']`).display).toBe('none');
    }
    expect(rule(shell, '.on > [data-phone-hidden], .on [data-tab-bar]').display).toBe('none');
    expect(rule(shell, '.header, .dock, .layer, .sheet', 'print').display).toBe('none');
  });

  it('joins the wide nav and chips with the canvas spacing and puts the hairline below the chips', () => {
    expect(rule(shell, '.on.on.on', wide)).toMatchObject({
      '--phone-nav-h': 'var(--tap-min)',
      'padding-top': 'calc(var(--phone-header-h) + var(--border-w-thick))',
    });
    expect(rule(shell, '.on.on.on', wide)['--phone-header-h']).toContain('var(--phone-nav-h)');
    expect(rule(shell, '.on .header', wide)).toMatchObject({ 'padding-bottom': '0', 'border-bottom-width': '0' });
    expect(rule(shell, '.on [data-phone-division-row]', wide)).toMatchObject({
      padding: 'var(--space-1) max(var(--space-4), var(--viewer-gutter, var(--space-4))) calc(var(--space-1) + var(--space-2) + var(--border-w-thick) + var(--capsule-hairline))',
      'border-bottom': '0',
    });
  });

  it('draws the wide chip divider at an actual half-pixel without adding a second header line', () => {
    expect(rule(shell, '.on [data-phone-division-row]::after', wide)).toMatchObject({
      position: 'absolute', inset: 'auto 0 0', height: 'var(--capsule-hairline)', background: 'var(--border)',
    });
  });

  it('centers the content and header in the same frame', () => {
    // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
    expect(rule(shell, '.on.on.on', wide)).toMatchObject({ '--phone-content-max': '1200px', 'max-width': 'var(--phone-content-max)', 'margin-inline': 'auto' });
    expect(rule(shell, '.on .header', wide)).toMatchObject({ 'max-width': 'var(--phone-content-max)', 'margin-inline': 'auto' });
    expect(rule(shell, '.header').position).toBe('fixed');
    expect(rule(shell, '.dock').position).toBe('fixed');
    expect(rule(shell, '.bell').position).toBe('absolute');
  });

  it('centers a solid capsule inside the transparent wide dock', () => {
    expect(rule(shell, '.dock', wide)).toEqual({
      bottom: 'var(--phone-dock-inset)', padding: '0', border: '0', background: 'transparent', 'pointer-events': 'none',
    });
    expect(rule(shell, '.tabBar', wide)).toMatchObject({
      // eslint-disable-next-line no-restricted-syntax -- The 520px width comes from the tablet design.
      width: 'min(520px, calc(100% - var(--space-4) * 2))',
      height: 'var(--space-16)', 'margin-inline': 'auto', border: 'var(--border-w) solid var(--border)',
      background: 'var(--surface)', 'box-shadow': 'var(--shadow-capsule)', 'border-radius': 'var(--radius-pill)', 'pointer-events': 'auto',
    });
    expect(rule(shell, '.tabList, .tab', wide).height).toBe('100%');
    expect(rule(shell, '.tab, .tabIndicator', wide)['border-radius']).toBe('var(--radius-pill)');
    const bell = rule(shell, '.bell', wide);
    expect(bell['pointer-events']).toBe('auto');
    expect(bell['inset-inline-start']).toContain('var(--viewer-edge');
    expect(rule(shell, '.bell').bottom).toBe('calc(100% + var(--space-2))');
  });

  it('reserves space for the capsule and bell and keeps the keyboard override', () => {
    expect(rule(shell, '.on.on.on', wide)).toMatchObject({
      // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects the safe-area fallback.
      '--phone-dock-inset': 'calc(var(--space-3) + env(safe-area-inset-bottom, 0px))',
      '--phone-bar-h': 'calc(var(--space-16) + var(--phone-dock-inset))',
      'padding-bottom': 'calc(var(--space-8) + var(--tab-bar-space))',
    });
    expect(rule(shell, '.on.on.on:has([data-phone-bell])')['--tab-bar-space']).toBe('calc(var(--phone-bar-h) + var(--tap-min) + var(--space-2))');
    expect(rule(shell, ".on[data-viewer-keyboard='open'] .dock").display).toBe('none');
  });

  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
  it('preserves the bottom sheet on phones and centers a dimmed 540px dialog on wide screens', () => {
    expect(rule(shell, '.sheet')).toMatchObject({
      position: 'fixed', inset: 'auto 0 0 0', width: '100%', margin: '0',
      'border-bottom': '0', 'border-radius': 'var(--radius-lg) var(--radius-lg) 0 0',
      animation: 'none',
    });
    expect(rule(shell, '.sheet', wide)).toMatchObject({
  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
      inset: '0', width: 'min(540px, calc(100% - 32px))', margin: 'auto',
  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
      'max-height': 'min(90dvh, calc(100dvh - 32px))',
      'border-radius': 'var(--radius-lg)', 'animation': 'none',
    });
    expect(rule(shell, '.sheet::backdrop').background).toBe('var(--overlay)');
    expect(rule(shell, '.layer', wide)).toMatchObject({
      'align-items': 'center', 'justify-content': 'center', background: 'var(--overlay)',
    });
  // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects existing literal values.
    expect(rule(shell, '.layerPanel', wide).width).toBe('min(540px, calc(100% - 32px))');
    expect(rule(shell, '.layerPanel').display).toBe('contents');
  });

  it('limits every collapsed style to narrow screens, keeping wide sticky filters below the header', () => {
    shell.walkRules((candidate) => {
      if (candidate.selector.includes('data-collapsed')) {
        expect(candidate.parent).toMatchObject({ type: 'atrule', name: 'media', params: 'screen and (width < 40rem)' });
      }
    });
    expect(rule(shell, '.on.on.on')['--phone-header-offset']).toBe('var(--phone-header-h)');
    expect(rule(schedule, '.divisionChips').top).toBe('var(--phone-header-offset)');
    expect(rule(info, '.controls').top).toBe('var(--phone-header-offset)');
  });
});
