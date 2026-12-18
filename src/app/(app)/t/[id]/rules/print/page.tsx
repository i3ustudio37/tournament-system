import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { deriveAutoBlocks } from '@/lib/rules/derive';
import { createDefaultRulesDocument } from '@/lib/rules/model';
import { buildOrganizerRulesSource } from '@/lib/rules/organizer-input';
import { buildRenderedRules } from '@/lib/rules/render-model';
import type { RulesRecord } from '@/lib/rules/records';
import { readRules } from '@/lib/rules/repository';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';

import { RulesPrintView } from './RulesPrintView';

// The owner's draft is not for search engines. The title (the tournament name only) is rendered in the page, where the name is known.
export const metadata: Metadata = { robots: { index: false, follow: false } };

/** Reads the session cookie and the owner's rules on every render. */
export const dynamic = 'force-dynamic';

/**
 * 競賽規程列印版（#14 計畫 §6）。只有擁有者能開（別人與不存在同一個 404）。
 * 內容是已儲存的規程加上即時帶入；隱藏的章節不印（列印＝公開版的樣子）。
 */
export default async function RulesPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const [user, { id: rawId }] = await Promise.all([requireUser(), params]);
  const id = parseTournamentId(rawId);

  if (id === null) notFound();

  const snapshot = await loadTournamentRenderSnapshot(id, user.id);

  if (snapshot === null) notFound();

  let record: RulesRecord | null;

  try {
    record = await readRules(id, user.id);
  } catch {
    throw new Error('無法載入競賽規程');
  }

  const { tournament, schedule, stages, teams } = snapshot;
  const source = buildOrganizerRulesSource({
    tournament: { name: tournament.name, venue: tournament.venue, units: tournament.units },
    schedule,
    stages,
    teams,
    registration: record?.registration ?? null,
    awardRule: record?.awardRule ?? null,
  });
  const rendered = buildRenderedRules({
    document: record?.document ?? createDefaultRulesDocument(),
    auto: deriveAutoBlocks(source),
    title: tournament.name,
    updatedAt: record?.contentUpdatedAt ?? null,
    awardRule: record?.awardRule ?? null,
  });

  return <RulesPrintView tournamentId={id} name={tournament.name} rendered={rendered} draft={record?.publishedAt == null} />;
}
