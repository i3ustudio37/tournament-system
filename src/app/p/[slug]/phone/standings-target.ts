import type { PublicTournamentV1 } from '@contract/v1';
import type { RoundRobinGroup } from '@participant/model/bracket';
import type { RankSelection } from '@participant/model/rankView';
import type { PublicBoardQuery } from '@/lib/public/board';

export type StandingsQuery = Pick<PublicBoardQuery, 'rankStage' | 'rankGroup'>;

export function standingsTargetHref(href: string, snapshot: PublicTournamentV1 | undefined, group: RoundRobinGroup): string {
  const [stageId, groupId = 'all'] = group.key.split(':');
  const stage = snapshot?.stages.find((entry) => entry.id === stageId);
  const division = snapshot?.schedule.divisions.find((entry) => entry.id === stage?.divisionId);
  if (!stage || !division) return href;

  const hashIndex = href.indexOf('#');
  const hash = hashIndex === -1 ? '' : href.slice(hashIndex);
  const [path, search] = (hashIndex === -1 ? href : href.slice(0, hashIndex)).split('?');
  const params = new URLSearchParams(search);
  params.set('d', String(division.divisionOrder));
  params.set('rankStage', String(stage.stageOrder));
  if (groupId !== 'all') params.set('rankGroup', groupId);
  else params.delete('rankGroup');
  return `${path}?${params}${hash}`;
}

export function standingsTarget(snapshot: PublicTournamentV1, divisionId: string | null, query: StandingsQuery | undefined): RankSelection | undefined {
  const stage = snapshot.stages.find((entry) => entry.divisionId === divisionId && String(entry.stageOrder) === query?.rankStage);
  if (!stage) return;
  // The ranking model validates the group against this stage and falls back to its first group.
  const groupId = typeof query?.rankGroup === 'string' ? query.rankGroup : 'all';
  return { stageId: stage.id, groupId };
}
