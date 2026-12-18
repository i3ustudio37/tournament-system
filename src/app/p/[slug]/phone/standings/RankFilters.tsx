'use client';

import { rankControls, OVERALL, type RankDivision, type RankSelection } from '@participant/model/rankView';
import { BigCapsule, type CapsuleRow } from '../Capsules';

export function rankFilterLabel(division: RankDivision, selection: RankSelection) {
  const { options, groups } = rankControls(division, selection);
  return [options.find((option) => option.id === selection.stageId)?.name, groups.find((group) => group.id === selection.groupId)?.name].filter(Boolean).join('・');
}

export function RankFilters({ division, selection, onSelect, followed, onClose, wide = false }: {
  division: RankDivision; selection: RankSelection; onSelect: (value: RankSelection) => void;
  followed: ReadonlySet<string>; onClose: () => void; wide?: boolean;
}) {
  const { options, groups, showGroups } = rankControls(division, selection);
  const rows: CapsuleRow[] = [{ key: 'stage', label: '階段', arrows: true, arrowsFrom: options[0]?.id === OVERALL ? 2 : 1,
    value: selection.stageId, options: options.map((option) => ({ value: option.id, label: option.name })),
    onChange: (stageId) => onSelect({ stageId, groupId: division.stages.find((stage) => stage.id === stageId)?.groups[0]?.id ?? 'all' }) }];
  if (showGroups) rows.push({ key: 'group', label: '組', value: selection.groupId,
    options: groups.map((group) => ({ value: group.id, label: group.name, dot: group.teamIds.some((id) => followed.has(id)) })),
    onChange: (groupId) => onSelect({ ...selection, groupId }) });
  return <BigCapsule open title={rankFilterLabel(division, selection)} rows={rows} onClose={onClose} width={wide ? 520 : undefined} anchor={wide ? 'right' : undefined} />;
}
