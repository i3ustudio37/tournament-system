/**
 * Proxy — runs before every matched request.
 *
 * Named `proxy`, not `middleware`: Next.js 16 deprecated the `middleware` file
 * convention and renamed it (`node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md`).
 * A `middleware.ts` still runs, but logs a deprecation warning on every build,
 * and shipping both files is a hard build error. This is the same file the
 * Supabase SSR guide calls middleware.
 *
 * Its one job is to refresh the Supabase session, so that by the time a Server
 * Component renders, the access token in the cookie is valid. Server Components
 * cannot do this themselves — cookies are read-only during render — so without
 * this file every expired token stays expired and operators are signed out
 * mid-session.
 *
 * What this file is *not*: an authorisation boundary. It does not decide who
 * may see what. Per Next's own guidance, and because a matcher change or a
 * moved Server Function silently removes proxy coverage, every protected page
 * and action calls `requireUser()` itself. Authorisation lives next to the data
 * — in RLS, and in the guard — not in a routing rule.
 */

import type { NextRequest, NextResponse } from 'next/server';

import { updateSession } from '@/lib/supabase/session';

export async function proxy(request: NextRequest): Promise<NextResponse> {
  return updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Everything except:
     *
     *   _next/static, _next/image  — build output and the image optimiser.
     *   favicon.ico                — requested on nearly every navigation.
     *   manifest.webmanifest       — 加到主畫面的 manifest（#121），不需 session。
     *   offline.html, offline.js   — 離線頁殼（#125），不刷新 session。
     *   api/public/                — 公開 API（#54、ADR 0015）：無 session 可更新；
     *                                updateSession 會帶 Set-Cookie 與 private 標頭，
     *                                CDN 因此不會快取。
     *   api/teams/template         — the blank roster spreadsheet. Deliberately
     *                                public (see the route's own comment), and
     *                                a download has no session to refresh.
     *   .well-known/apple-app-site-association
     *                              — 通用連結（#137）：Apple 的 CDN 來抓，沒有
     *                                session；沒有副檔名，下面的資產規則抓不到它。
     *   *.<asset extension>        — files served straight out of `public/`,
     *                                including the brand PNGs under /logo.
     *
     * Static assets are excluded because refreshing a session costs a
     * round-trip to the auth server, and doing that for every PNG on a page is
     * both slow and a way to race two refreshes against one token.
     *
     * Note that `_next/data` requests run this proxy regardless of the pattern.
     * Next.js forces that on purpose, so protecting a page cannot leave its
     * data route unprotected.
     */
    '/((?!_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|offline\\.(?:html|js)$|api/public/|api/teams/template|\\.well-known/apple-app-site-association$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|css|js|map|txt|xml|woff|woff2|ttf|otf)$).*)',
  ],
};
