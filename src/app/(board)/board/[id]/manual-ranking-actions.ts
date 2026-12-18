'use server';

import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail, listTeams } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { parseStageId } from '@/lib/stages/config';
import { listStages, listScoredMatches, listStageEntries, readScheduleRevision } from '@/lib/stages/repository';
import { listTieResolutions } from '@/lib/stages/tie-resolutions';
import { confirmationGroups, CONFIRMATION_SUBMITTED } from '@/lib/stages/group-confirmation';
import { writeManualRanking } from '@/lib/stages/manual-rankings';
import { manualRankingError } from '@/lib/stages/manual-ranking-records';
import { rankingBasis } from '@/lib/engine/manual-ranking';
import { revalidatePath } from 'next/cache';
import { matchWriteError } from '@/lib/stages/match-write-response';

async function changeManualRanking(form: FormData, clear: boolean) {
  const user = await requireUser();
  const id = parseTournamentId(form.get('tournamentId'));
  const stageId = parseStageId(form.get('stageId'));
  const groupRaw = form.get('groupNo');
  const revisionRaw = form.get('schedule_revision');
  const generic = { error: '無法儲存，請稍後再試。', savedAt: null };
  if (!id || !stageId || typeof groupRaw !== 'string' || !/^\d+$/.test(groupRaw)
    || typeof revisionRaw !== 'string' || !/^\d+$/.test(revisionRaw)) return generic;
  const groupNo = Number(groupRaw), revision = Number(revisionRaw);
  if (!Number.isSafeInteger(groupNo) || !Number.isSafeInteger(revision) || revision >= Number.MAX_SAFE_INTEGER) return generic;
  if (!await getTournamentDetail(id, user.id)) return generic;
  try {
    if (await readScheduleRevision(id) !== revision) return { error: matchWriteError('stale_revision', 'advance'), savedAt: null };
    const [stages, matches, entries, teams, tieResolutions] = await Promise.all([
      listStages(id), listScoredMatches(id), listStageEntries(id), listTeams(id), listTieResolutions(id),
    ]);
    if (await readScheduleRevision(id) !== revision) return { error: matchWriteError('stale_revision', 'advance'), savedAt: null };
    const stage = stages.find(s => s.id === stageId);
    if (!stage || (stage.format !== 'round_robin' && stage.format !== 'swiss')) return generic;
    // Deliberately omit manual records: the basis always describes automatic ranks.
    const group = confirmationGroups(stage, { stages, matches, entries, teams, tieResolutions, manualRankings: [] }).find(g => g.groupNo === groupNo);
    if (!group) return generic;
    if (group.submitted) return { error: CONFIRMATION_SUBMITTED, savedAt: null };
    if (!group.complete || !group.ranking.length) return generic;
    const teamIds = form.getAll('teamId');
    const members = new Set(group.ranking.map(r => r.teamId));
    if (!clear && (teamIds.length !== members.size || new Set(teamIds).size !== members.size
      || !teamIds.every((value): value is string => typeof value === 'string' && members.has(value)))) return generic;
    const result = await writeManualRanking(id, revision, stageId, groupNo, clear ? null : {
      teamIds: teamIds as string[], basis: rankingBasis(group.ranking),
    });
    const error = manualRankingError(result.status);
    if (error) return { error, savedAt: null };
    revalidatePath(`/board/${id}`);
    revalidatePath(`/t/${id}`, 'layout');
    return { error: null, savedAt: Date.now(), revision: result.revision };
  } catch { return generic; }
}
export async function setGroupManualRanking(_previous: unknown, form: FormData) { return changeManualRanking(form, false); }
export async function clearGroupManualRanking(_previous: unknown, form: FormData) { return changeManualRanking(form, true); }
