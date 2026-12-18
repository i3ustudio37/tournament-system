import 'server-only';
import { cache } from 'react';
import { loadTournamentRenderSnapshot } from './organizer-flow-data';
import { buildGenerateReadiness, retryPublicationReadiness } from './stages/generate-readiness';
import { listCurrentDrawSnapshots } from './stages/repository';
import { schedulePrerequisites } from './schedule-prerequisites';
import { divisionStagesPath, divisionTeamsPath } from './divisions/routing';

/** One revision-consistent rehearsal shared by the preparation page and rail.
 * This is a preview, never authorization to write: generateSchedule rechecks everything.
 */
export const loadPreparationData = cache(async (tournamentId: string, ownerId: string, forPublication = false) => {
  const snapshot = await loadTournamentRenderSnapshot(tournamentId, ownerId);
  if (!snapshot) return null;
  const { tournament, schedule, teams, stages, matches } = snapshot;
  // The trial uses the saved draws, and a temporary fixed-seed draw for any
  // stage without one (never written): it only has to produce times.
  const drawSnapshots = await listCurrentDrawSnapshots(tournament.id);
  const input = { schedule, teams, stages, drawSnapshots, matches };
  const { fullResult: generation, ...readiness } = buildGenerateReadiness(input);
  // A missing draw is not a blocker: the trial drew it temporarily, and
  // generateSchedule draws with the server RNG (stages/actions.ts). Only real
  // generation errors block.
  const blockedReason = matches.some(match => match.status === 'playing')
    ? '有正在進行的比賽，請先完成計分後再重新產生。'
    : generation.ok ? null : generation.error;
  const publicationRetry = forPublication && !generation.ok && !matches.some(({ status }) => status === 'playing')
    ? retryPublicationReadiness(input) : null;
  const prerequisites = schedulePrerequisites(schedule, blockedReason);
  const base = `/t/${tournament.id}`;
  prerequisites.items = prerequisites.items.map(item => ({
    ...item,
    href: `${base}?step=${item.key === 'event-days' || item.key === 'courts' ? 'resources' : item.key === 'generator' ? 'generate' : 'divisions'}${item.key === 'generator' ? '#generation-checklist' : item.href}`,
  }));
  for (const division of schedule.divisions) {
    const teamCount = teams.filter(team => team.divisionId === division.id).length;
    const stageCount = stages.filter(stage => stage.divisionId === division.id).length;
    prerequisites.items.push(
      { key: `${division.id}-teams`, label: `${division.name} · 隊伍`, ready: teamCount > 0,
        detail: `${teamCount} 隊`, href: divisionTeamsPath(tournament.id, division.id) },
      { key: `${division.id}-stages`, label: `${division.name} · 賽制`, ready: stageCount > 0,
        detail: `${stageCount} 個階段`, href: divisionStagesPath(tournament.id, division.id) },
    );
  }
  return { snapshot, prerequisites, blockedReason, readiness, publicationRetry };
});
