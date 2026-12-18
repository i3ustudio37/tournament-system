'use server';

import { listManualRankings } from '@/lib/stages/manual-rankings';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail, listTeams } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { parseStageId } from '@/lib/stages/config';
import { listStages, listScoredMatches, listStageEntries, readScheduleRevision } from '@/lib/stages/repository';
import { listTieResolutions } from '@/lib/stages/tie-resolutions';
import { confirmationGroups, CONFIRMATION_SUBMITTED } from '@/lib/stages/group-confirmation';
import { listGroupConfirmations, writeGroupConfirmation } from '@/lib/stages/group-confirmations';
import { confirmationError } from '@/lib/stages/group-confirmation-records';
import { revalidatePath } from 'next/cache';
import { matchWriteError } from '@/lib/stages/match-write-response';

async function changeConfirmation(form: FormData, cancel: boolean) {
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
    const [stages, matches, entries, teams, tieResolutions, manualRankings, groupConfirmations] = await Promise.all([
      listStages(id), listScoredMatches(id), listStageEntries(id), listTeams(id), listTieResolutions(id), listManualRankings(id), listGroupConfirmations(id),
    ]);
    if (await readScheduleRevision(id) !== revision) return { error: matchWriteError('stale_revision', 'advance'), savedAt: null };
    const stage = stages.find(s => s.id === stageId);
    if (!stage) return generic;
    const group = confirmationGroups(stage, { stages, matches, entries, teams, tieResolutions, manualRankings, groupConfirmations }).find(g => g.groupNo === groupNo);
    if (!group) return generic;
    // U2: after advancement only a fresh confirmation of an invalidated
    // (non-legacy) record is allowed; M48 re-checks this under its lock.
    if (group.submitted && (cancel || !group.invalid)) return { error: CONFIRMATION_SUBMITTED, savedAt: null };
    if (!cancel && (!group.complete || group.tied || !group.ranking.length)) return generic;
    const result = await writeGroupConfirmation(id, revision, stageId, groupNo, cancel ? null : group.ranking);
    const error = confirmationError(result.status);
    if (error) return { error, savedAt: null };
    revalidatePath(`/board/${id}`);
    revalidatePath(`/t/${id}`, 'layout');
    return { error: null, savedAt: Date.now(), revision: result.revision };
  } catch { return generic; }
}
export async function confirmGroup(_previous: unknown, form: FormData) { return changeConfirmation(form, false); }
export async function unconfirmGroup(_previous: unknown, form: FormData) { return changeConfirmation(form, true); }
