/**
 * Redirect-target validation.
 *
 * Deliberately a module of its own, with no Next.js and no Supabase imports:
 * this is the single check standing between the sign-in form and an open
 * redirect, and keeping it pure means it can be exercised directly by
 * `./redirect.test.ts` rather than only through a rendered page. A security
 * control nobody can test in isolation tends to become a security control
 * nobody tests.
 */

export const LOGIN_PATH = '/login';

/**
 * C0 controls plus DEL. Browsers strip tab, LF and CR from a URL before
 * resolving it, so `/\t/evil.example` becomes `//evil.example` — a different
 * origin — after any naive prefix check has already passed it.
 */
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/;

/** Long enough for any real path; short enough to bound what we echo back. */
const MAX_LENGTH = 2048;

/**
 * Narrow an untrusted "where to go next" value to a path on this origin, or
 * `null` if it is not one.
 *
 * Without this the sign-in form is an open redirect: a link to
 * `/login?redirectTo=https://evil.example/login` hands an attacker a page that
 * carries our domain in the URL bar, collects a password, and forwards the
 * operator to a convincing clone. The value arrives from two places an attacker
 * controls — the query string, and the hidden form field the query string
 * populates — so it is validated at the point it is acted on, not at the point
 * it is rendered.
 *
 * Rejected, and why:
 *
 *   * `https://evil.example`, `mailto:…`  — not a path at all.
 *   * `//evil.example`                     — scheme-relative; a browser reads
 *                                            this as another origin.
 *   * `/\evil.example`                     — browsers normalise `\` to `/`,
 *                                            making it scheme-relative too.
 *   * `/<TAB>/evil.example`                — the tab is stripped by the browser
 *                                            *before* the URL is resolved,
 *                                            leaving `//evil.example`.
 *   * `/login…`                            — safe, but bounces a freshly
 *                                            signed-in operator back to the
 *                                            form they just completed.
 *
 * Accepted: a single leading `/` followed by anything else, query and fragment
 * included.
 */
export function safeRedirectTarget(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_LENGTH) return null;

  // Must be a path, and must not be scheme-relative — in either slash.
  if (raw[0] !== '/') return null;
  if (raw[1] === '/' || raw[1] === '\\') return null;

  if (CONTROL_CHARACTERS.test(raw)) return null;

  if (
    raw === LOGIN_PATH ||
    raw.startsWith(`${LOGIN_PATH}?`) ||
    raw.startsWith(`${LOGIN_PATH}/`)
  ) {
    return null;
  }

  return raw;
}
