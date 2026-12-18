import type { Metadata, Viewport } from 'next';
import { notFound } from 'next/navigation';
import { redirectToLowercaseSlug } from '@/lib/public/slug-case';
import { readPublicPage, retryPublishedRules } from '@/lib/public/page-data';
import { getPublicTournament } from '@/lib/public/read';
import { readPublicRules, type PublicRules as PublicRulesData } from '@/lib/public/rules';
import { rulesV1 } from '@/lib/public/contract/to-v1';
import { buildRules } from '@participant/model/rules';
import { ViewerFrame } from '../../_viewer/ViewerFrame';
import { PublicBoard } from './PublicBoard';
import { PublicRules } from './PublicRules';
import { PublicRulesMode } from './PublicRulesMode';
import { PurgeOfflineSnapshot } from './OfflineSnapshot';
import { RulesSection } from './phone/info/RulesSection';
import type { RulesContent } from './PublicRulesStream';

function rulesContent(rules: PublicRulesData, href: string): RulesContent {
  const phone = buildRules({ rules: rulesV1(rules), timeZone: 'Asia/Taipei' });
  return {
    status: 'available',
    desktop: <PublicRules rules={rules} pdfHref={href} />,
    phone: phone === null ? null : <RulesSection rules={phone} printHref={href} />,
  };
}

async function retryRulesAction(slug: string): Promise<RulesContent> {
  'use server';
  const result = await retryPublishedRules(slug);
  return result.status === 'available' ? rulesContent(result.rules, `/p/${slug}/rules`) : result;
}

async function readOptionalIntroPath(slug: string, signal: AbortSignal) {
  // The intro link is optional even if its separate read path cannot load.
  return import('@/lib/public/intro-read')
    .then(({ readPublicIntroPath }) => readPublicIntroPath(slug, signal))
    .catch(() => null);
}

/**
 * Scores change while somebody is standing in front of this page. There is
 * nothing here to cache.
 */
export const dynamic = 'force-dynamic';

/**
 * Lets the page draw under the home indicator, so the bottom tab bar can pad
 * itself with `env(safe-area-inset-bottom)` instead of floating above a gap.
 */
export const viewport: Viewport = { viewportFit: 'cover' };

/**
 * The tournament's name in the tab title, at the cost of one extra one-row read.
 *
 * The private pages deliberately use static metadata — nobody navigates to a
 * workspace by tab title, and the second query buys nothing. This link is
 * different: it is pasted into group chats, and what a recipient sees before
 * tapping is this string. An unpublished or unknown slug gets the generic title,
 * so the tab is not a side channel that confirms a tournament exists.
 *
 * #14: an unpublished tournament whose rules the organizer made public is in
 * 規程模式 — the page shows the rules, so the title names them. The rules read is
 * memoised per request (`readPublicRules`), so the page reuses this call. Only
 * the tournament name is used, never rules text.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  redirectToLowercaseSlug(slug);
  // A scoreboard is not something to index; the link is handed out on purpose.
  const robots = { index: false, follow: false };
  const tournament = await getPublicTournament(slug).catch(() => null);

  if (tournament !== null) {
    return {
      title: `${tournament.name} · 賽況`,
      description: `${tournament.name} 的公開賽程表、賽程圖、排名與最終名次。`,
      robots,
    };
  }

  const rules = await readPublicRules(slug).catch(() => null);

  if (rules !== null) {
    return { title: `${rules.name} · 競賽規程`, description: `${rules.name} 競賽規程`, robots };
  }

  return { title: '賽況 · 賽事資訊', description: undefined, robots };
}

/**
 * The public scoreboard.
 *
 * No login, no chrome, no edit controls anywhere — which is why this route sits
 * outside the `(app)` group. The audience is a player standing at the piste with
 * a phone on cellular, and the question they have is "when do I play next",
 * followed eventually by "who won".
 *
 * A 404 covers all three misses: a slug that does not exist, a slug that is not
 * published (and has no public rules, #14), and a slug that could not be one. They must be indistinguishable —
 * a distinct "not published yet" page would confirm to anybody guessing that the
 * tournament is real, which is the one fact `is_public = false` hides. See
 * `@/lib/public/read` for how the query enforces that.
 */
export default async function PublicBoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  redirectToLowercaseSlug(slug);
  const introController = new AbortController();
  const introPath = readOptionalIntroPath(slug, introController.signal);
  const page = await readPublicPage(slug).catch((error: unknown) => {
    introController.abort();
    throw error;
  });
  const { board, rules } = page;

  if (board === null) {
    // #14 規程模式: not published, rules public. Only what get_public_rules_v1 returned.
    if (rules === null) {
      introController.abort();
      notFound();
    }

    return <><PurgeOfflineSnapshot code={slug} /><PublicRulesMode rules={rules} pdfHref={`/p/${slug}/rules`}
      introPath={await introPath} /></>;
  }

  const readAt = new Date(board.readAt);
  const now = Number.isFinite(readAt.getTime()) ? readAt : null;
  const basePath = `/p/${board.tournament.publicSlug}`;
  const rulesHref = `${basePath}/rules`;
  const rulesStream = page.streamedRules && {
    initial: page.streamedRules.then((result) => (
      result.status === 'available' ? rulesContent(result.rules, rulesHref) : result
    )),
    retryRulesAction: retryRulesAction.bind(null, board.tournament.publicSlug),
  };

  return (
    <ViewerFrame><PublicBoard
      key={board.tournament.publicSlug}
      viewer
      board={board}
      query={query}
      basePath={basePath}
      now={now}
      rules={rules}
      rulesStream={rulesStream}
      rulesPdfHref={rulesHref}
      introPath={await introPath}
    /></ViewerFrame>
  );
}
