import { isDivisionScheduleDone, type OrganizerFlowDivision } from './organizer-flow';

export function overviewRoster(division: Pick<OrganizerFlowDivision, 'teamCount' | 'rosterConfirmed'>) {
  const hasTeams = division.teamCount > 0;
  const done = hasTeams && division.rosterConfirmed === true;
  return {
    done,
    label: `${division.teamCount} 隊${hasTeams && !done ? ' · 未確認' : ''}`,
    missing: !hasTeams ? '尚無隊伍' : done ? null : '名單未確認',
  };
}

export function overviewMissingItem(division: OrganizerFlowDivision): string {
  const { missing } = overviewRoster(division);
  if (missing) return missing;
  if (division.missingItems?.length) return division.missingItems[0];
  if (division.resourcesReady === false) return '缺比賽日或場地';
  if (division.stageCount === 0) return '尚未設定賽制';
  if (division.drawState === 'none') return '尚未抽籤';
  if (division.drawState === 'stale') return '需重新抽籤';
  return isDivisionScheduleDone(division) ? '—' : '缺賽程';
}
