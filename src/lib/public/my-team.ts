/**
 * Followed teams on the public board — the pure half of the highlight.
 *
 * #123 merged the old single "my team" into 隊伍追蹤 (`./follows`): a spectator
 * may follow several teams, and every tab marks all of them: a steel
 * blue background on anything carrying `data-team-id="<id>"` (a `<rect>` in the
 * SVG diagrams gets it as its fill). The tabs stay server components; they only
 * add the attribute where a team is named. One client component (`MyTeamHighlight`) reads the choice and adds a
 * single style rule for it.
 *
 * The choice comes from localStorage, which anybody can edit, and it ends up
 * inside CSS. So it has to be a UUID — the only shape a team id has — and one of
 * this tournament's teams before any rule is built; the id is still passed
 * through `CSS.escape`, and the rule is added as a stylesheet object or as a
 * `<style>` element's text, never as markup.
 */

/**
 * The pre-#123 "my team" key. Read once to migrate into `./follows` and kept for
 * one release so a rollback still finds the old choice.
 */
export function publicTeamStorageKey(basePath: string): string {
  return `public-team:${basePath}`;
}

const TEAM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTeamUuid(value: unknown): value is string {
  return typeof value === 'string' && TEAM_UUID.test(value);
}

/** The stored team id when it is a UUID and one of `teamIds`, else null. */
export function trustedMyTeamId(stored: unknown, teamIds: Iterable<string>): string | null {
  if (!isTeamUuid(stored)) return null;

  for (const id of teamIds) {
    if (id === stored) return stored;
  }

  return null;
}

/** The stored ids that are UUIDs and in `teamIds`, deduplicated, in stored order. */
export function trustedFollowedTeamIds(stored: readonly unknown[], teamIds: Iterable<string>): string[] {
  const known = new Set(teamIds);
  const out: string[] = [];

  for (const value of stored) {
    if (isTeamUuid(value) && known.has(value) && !out.includes(value)) out.push(value);
  }

  return out;
}

/**
 * The style rule that marks one or more teams.
 *
 * The name itself gets the background — an SVG `<rect>` carrying the id gets
 * it as its fill, since `background-color` does nothing there — and a row marked
 * `data-my-team-row` gets it too when the team is in it, so a fixture reads as
 * "mine" at a glance. The color comes from `--my-team-bg` on the board, with a
 * light-theme fallback. Screen only: paper keeps its plain look.
 */
export function myTeamHighlightCss(
  teamIds: string | readonly string[],
  escape: (value: string) => string,
): string {
  const ids = typeof teamIds === 'string' ? [teamIds] : teamIds;
  const teams = ids.map((id) => `[data-team-id="${escape(id)}"]`);
  const list = (prefix: string, suffix = '') => teams.map((team) => `${prefix}${team}${suffix}`).join(', ');

  return [
    '@media screen {',
    `${list('')} { background-color: var(--my-team-bg, #E0EAF3); border-radius: var(--radius-xs, 4px); }`,
    `${list('rect')} { fill: var(--my-team-bg, #E0EAF3); }`,
    `${list('[data-my-team-row]:has(', ')')} { background-color: var(--my-team-bg, #E0EAF3); }`,
    '}',
  ].join('\n');
}

/** The rule for the stored follows, or null when none of them is on this board. */
export function followedTeamsHighlightFor(
  stored: readonly unknown[],
  teamIds: Iterable<string>,
  escape: (value: string) => string,
): string | null {
  const trusted = trustedFollowedTeamIds(stored, teamIds);

  return trusted.length === 0 ? null : myTeamHighlightCss(trusted, escape);
}

/** The rule for a stored choice, or null when nothing should be marked. */
export function myTeamHighlightFor(
  stored: unknown,
  teamIds: Iterable<string>,
  escape: (value: string) => string,
): string | null {
  const teamId = trustedMyTeamId(stored, teamIds);

  return teamId === null ? null : myTeamHighlightCss(teamId, escape);
}

export interface HighlightStyleElement {
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  remove(): void;
}

export interface HighlightDocument<Style extends HighlightStyleElement> {
  adoptedStyleSheets?: CSSStyleSheet[];
  head: { append(node: Style): void };
  createElement(tagName: 'style'): Style;
}

export interface HighlightEnvironment<Style extends HighlightStyleElement> {
  document: HighlightDocument<Style>;
  /** Absent where constructable stylesheets are not supported. */
  CSSStyleSheet?: { new (): CSSStyleSheet };
}

/**
 * Add `css` to the document and return a function that removes exactly it.
 *
 * A constructed stylesheet in `adoptedStyleSheets` where the browser supports
 * one; otherwise a `<style>` element whose `textContent` is the rule.
 */
export function installMyTeamHighlight<Style extends HighlightStyleElement>(
  css: string,
  environment: HighlightEnvironment<Style>,
): () => void {
  const { document } = environment;
  const Sheet = environment.CSSStyleSheet;

  if (Sheet !== undefined && Array.isArray(document.adoptedStyleSheets)) {
    try {
      const sheet = new Sheet();

      sheet.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

      return () => {
        document.adoptedStyleSheets = (document.adoptedStyleSheets ?? []).filter(
          (adopted) => adopted !== sheet,
        );
      };
    } catch {
      // Fall back to a style element below.
    }
  }

  const style = document.createElement('style');

  style.setAttribute('data-my-team-highlight', '');
  style.textContent = css;
  document.head.append(style);

  return () => style.remove();
}
