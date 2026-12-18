import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
  installMyTeamHighlight,
  isTeamUuid,
  myTeamHighlightCss,
  myTeamHighlightFor,
  publicTeamStorageKey,
  trustedMyTeamId,
  type HighlightStyleElement,
} from './my-team';

const MINE = '0b6f3c1e-4a2d-4f7b-9c1a-2e3d4f5a6b7c';
const OTHER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const TEAM_IDS = [OTHER, MINE];

/** What `CSS.escape` does to the characters a UUID can hold: escape a leading digit. */
function cssEscape(value: string): string {
  return value.replace(/^(\d)/, (digit) => `\\${digit.charCodeAt(0).toString(16)} `);
}

describe('my team storage key', () => {
  it('keeps the key TeamFinder has always used', () => {
    expect(publicTeamStorageKey('/p/summer-cup')).toBe('public-team:/p/summer-cup');
  });
});

describe('trustedMyTeamId', () => {
  it('accepts a UUID of this tournament, in either case', () => {
    expect(trustedMyTeamId(MINE, TEAM_IDS)).toBe(MINE);
    expect(isTeamUuid(MINE.toUpperCase())).toBe(true);
  });

  it.each([
    ['nothing stored', null],
    ['an empty string', ''],
    ['a legacy non-UUID id', 'team-a'],
    ['a selector break-out', `${MINE}"] , * { display: none } [x="`],
    ['a UUID with a trailing newline', `${MINE}\n`],
    ['a UUID with surrounding spaces', ` ${MINE} `],
    ['a UUID without hyphens', MINE.replaceAll('-', '')],
    ['a number', 42],
    ['an array', [MINE]],
  ])('rejects %s', (_case, stored) => {
    expect(trustedMyTeamId(stored, [...TEAM_IDS, String(stored)])).toBeNull();
  });

  it('rejects a well-formed UUID that is another tournament\'s team', () => {
    const elsewhere = 'c0ffee00-1234-4abc-8def-0123456789ab';
    expect(isTeamUuid(elsewhere)).toBe(true);
    expect(trustedMyTeamId(elsewhere, TEAM_IDS)).toBeNull();
    expect(trustedMyTeamId(MINE, [])).toBeNull();
  });
});

describe('myTeamHighlightCss', () => {
  it('passes the id through the escape function and marks name, SVG backdrop and row on screen only', () => {
    const escape = vi.fn(cssEscape);
    const css = myTeamHighlightCss(MINE, escape);

    expect(escape).toHaveBeenCalledWith(MINE);
    expect(css.startsWith('@media screen {')).toBe(true);
    expect(css.trimEnd().endsWith('}')).toBe(true);
    expect(css).toContain(`[data-team-id="${cssEscape(MINE)}"] { background-color: var(--my-team-bg`);
    expect(css).toContain(`rect[data-team-id="${cssEscape(MINE)}"] { fill: var(--my-team-bg`);
    expect(css).toContain(`[data-my-team-row]:has([data-team-id="${cssEscape(MINE)}"])`);
    // Background only: no ★ in front of the name any more.
    expect(css).not.toContain('::before');
    expect(css).not.toContain('★');
    // Only the escaped form reaches the rule.
    const leadingDigit = '1b6f3c1e-4a2d-4f7b-9c1a-2e3d4f5a6b7c';
    expect(myTeamHighlightCss(leadingDigit, cssEscape)).not.toContain(`"${leadingDigit}"`);
  });

  it('builds no rule for a non-UUID or another tournament\'s id', () => {
    const escape = vi.fn(cssEscape);

    expect(myTeamHighlightFor('team-a', ['team-a'], escape)).toBeNull();
    expect(myTeamHighlightFor(`${MINE}"]{}`, TEAM_IDS, escape)).toBeNull();
    expect(myTeamHighlightFor('c0ffee00-1234-4abc-8def-0123456789ab', TEAM_IDS, escape)).toBeNull();
    expect(myTeamHighlightFor(null, TEAM_IDS, escape)).toBeNull();
    expect(escape).not.toHaveBeenCalled();
    expect(myTeamHighlightFor(MINE, TEAM_IDS, escape)).toBe(myTeamHighlightCss(MINE, cssEscape));
  });
});

class FakeStyle implements HighlightStyleElement {
  textContent: string | null = null;
  attributes = new Map<string, string>();
  removed = false;
  set innerHTML(_value: string) {
    throw new Error('innerHTML must not be used');
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  remove() {
    this.removed = true;
  }
}

function fakeDocument(adopted: CSSStyleSheet[] | undefined) {
  const appended: FakeStyle[] = [];

  return {
    appended,
    document: {
      adoptedStyleSheets: adopted,
      head: { append: (node: FakeStyle) => { appended.push(node); } },
      createElement: () => new FakeStyle(),
    },
  };
}

class FakeSheet {
  static created: FakeSheet[] = [];
  text: string | null = null;
  constructor() {
    FakeSheet.created.push(this);
  }
  replaceSync(text: string) {
    this.text = text;
  }
}

describe('installMyTeamHighlight', () => {
  it('adopts a constructed stylesheet and removes only that sheet', () => {
    const existing = { id: 'page' } as unknown as CSSStyleSheet;
    const { document, appended } = fakeDocument([existing]);
    FakeSheet.created = [];

    const remove = installMyTeamHighlight('rule', {
      document,
      CSSStyleSheet: FakeSheet as unknown as { new (): CSSStyleSheet },
    });

    expect(FakeSheet.created).toHaveLength(1);
    expect(FakeSheet.created[0].text).toBe('rule');
    expect(document.adoptedStyleSheets).toEqual([existing, FakeSheet.created[0]]);
    expect(appended).toEqual([]);

    remove();
    expect(document.adoptedStyleSheets).toEqual([existing]);
  });

  it('falls back to a style element\'s textContent without adoptedStyleSheets', () => {
    const { document, appended } = fakeDocument(undefined);

    const remove = installMyTeamHighlight('rule', { document, CSSStyleSheet: undefined });

    expect(appended).toHaveLength(1);
    expect(appended[0].textContent).toBe('rule');
    expect(appended[0].attributes.has('data-my-team-highlight')).toBe(true);
    remove();
    expect(appended[0].removed).toBe(true);
  });

  it('falls back to a style element when the constructed sheet rejects the rule', () => {
    const { document, appended } = fakeDocument([]);
    class Refusing {
      replaceSync() {
        throw new Error('not allowed');
      }
    }

    installMyTeamHighlight('rule', {
      document,
      CSSStyleSheet: Refusing as unknown as { new (): CSSStyleSheet },
    });

    expect(document.adoptedStyleSheets).toEqual([]);
    expect(appended[0].textContent).toBe('rule');
  });
});

describe('MyTeamHighlight component', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../../app/p/[slug]/MyTeamHighlight.tsx', import.meta.url)),
    'utf8',
  );

  it('escapes with CSS.escape and never writes markup', () => {
    expect(source).toContain('followedTeamsHighlightFor(followedIds, teamIds, CSS.escape)');
    expect(source).toContain('installMyTeamHighlight');
    expect(source).not.toMatch(/innerHTML|dangerouslySetInnerHTML|InlineScript/);
  });
});

describe('my team colors', () => {
  const board = readFileSync(
    fileURLToPath(new URL('../../app/p/[slug]/board.module.css', import.meta.url)),
    'utf8',
  );

  it('uses steel blue, 26% on the dark surface and 16% on the light one', () => {
    expect(board).toContain('--my-team-bg: color-mix(in srgb, var(--steel-500) 26%, var(--surface));');
    expect(board).toMatch(/:global\(\[data-theme="light"\]\) \.board \{ --my-team-bg: color-mix\(in srgb, var\(--steel-500\) 16%, var\(--surface\)\); \}/);
    expect(board).not.toContain('--my-team-star');
  });
});
