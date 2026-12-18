import { sampleData } from '../schedule-view/fixtures';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';
import { buildScheduleEditModel, scheduleConflictCounts, scheduleEditCounts, type ScheduleEditFields } from '@/lib/stages/schedule-edit-model';
import { eventTimestamp } from '@/lib/stages/mapping';
import { scheduleRegenerateConfirm } from '@/lib/stages/generate-panel-model';
import type { BlockingLockedMatch } from '@/lib/stages/locked-placement';
import type { ScheduleEditPreview } from '@/app/(app)/t/[id]/schedule-step/useScheduleEditor';

export const states = [
  ['edit', '編輯'], ['484', '484 表格拖曳'], ['485', '485 表格移動'], ['486', '486 對調確認'],
  ['487', '487 衝突警告'], ['488', '488 衝突提示'], ['489', '489 鎖定'], ['489-division', '489 鎖定單組'], ['490', '490 場次號'],
  ['492', '492 窄版拖曳'], ['493', '493 重新產生・強度 2'], ['494', '494 重新產生・強度 1'],
  ['494-division', '494 單組重新產生'], ['494-renumber', '494 重新編號'],
  ['blocked', '擋住的鎖定場次'], ['508', '508 列表編輯'], ['509', '509 列表拖曳'], ['510', '510 列表移動'],
] as const;

export function scheduleEditSample(state: string, day?: string) {
  const { rail, overview, snapshot: { stages, matches, schedule, teams } } = sampleData('table');
  const division = state === '494-division' || state === '489-division';
  const lockSample = state === '489' || state === '489-division';
  const list = ['508', '509', '510'].includes(state);
  const query = parseScheduleView({ d: division ? '1' : undefined, view: list ? 'list' : 'table', day },
    schedule.divisions, schedule.days, stages);
  const [firstDay, secondDay] = schedule.days;
  const match = matches.find(match => match.matchNo === 10)!;
  const other = matches.find(match => match.matchNo === 19)!;
  const conflicting = matches.find(match => match.matchNo === 18)!;
  const lockedNos = new Set(state === '494-division' ? [1, 2, 3, 4, 5, 6, 7, 8] : state === '494' ? [1, 2, 3] : [1, 2]);
  const starts = [480, 535, 590, 645, 780, 835, 890, 945, 985];
  const secondDayStarts = lockSample ? [480, 510, 540, 570, 600, 630, 660, 690, 780, 810, 840] : starts;
  const firstDayCount = lockSample ? 48 : 68;
  const byes = matches.slice(129);
  for (const row of byes) {
    row.scheduledAt = null;
    row.courtNo = null;
    row.matchNo = null;
  }
  // Weekday, court and group assignments are synthetic. The same sequence drives each reference state.
  for (const [index, row] of matches.slice(0, 129).entries()) {
    const onFirstDay = index < firstDayCount;
    const day = onFirstDay ? firstDay : secondDay;
    const slot = onFirstDay ? index : index - firstDayCount;
    const minute = (onFirstDay ? starts : secondDayStarts)[Math.floor(slot / 8)];
    row.scheduledAt = eventTimestamp(day.date, minute);
    row.courtNo = slot % 8 + 1;
    row.endScores = null;
    row.scoreA = row.scoreB = null;
    const divisionId = row.stageId.split('-')[0];
    const teamCount = divisionId === '3' ? 12 : 32;
    const teamOffset = (slot * 2 + Math.floor(slot / 8) * 2) % teamCount;
    const hasNamedTeams = divisionId !== '3' || slot % 8 < 6;
    row.teamAId = hasNamedTeams ? `${divisionId}-team-${teamOffset + 1}` : null;
    row.teamBId = hasNamedTeams ? `${divisionId}-team-${teamOffset + 2}` : null;
    row.status = 'pending';
  }
  const stamp = (minute: number) => eventTimestamp(firstDay.date, minute);
  if (state === '489-division') {
    const bye = matches.findLast(row => row.stageId === '1-2' && row.matchNo !== null);
    if (bye) {
      bye.scheduledAt = null;
      bye.courtNo = null;
      bye.matchNo = null;
    }
  }
  const cleared = matches.find(match => match.matchNo === 20)!;
  cleared.courtNo = 1;
  cleared.scheduledAt = lockSample ? stamp(890) : eventTimestamp(secondDay.date, 985);
  const option = matches.find(match => match.matchNo === 12)!;
  if (state === '492') other.courtNo = 4;
  const fields: ScheduleEditFields[] = matches.map(match => ({
    id: match.id, schedule_locked: lockedNos.has(match.matchNo ?? -1),
    generated_court_no: match.courtNo, generated_scheduled_at: match.scheduledAt,
  }));

  const position = { dayId: firstDay.id, courtNo: state === '492' ? 3 : 4, minute: 590 };
  const moved = ['485', '488', '490', '493', '494-division', '494-renumber', '510'].includes(state);
  if (moved) {
    match.courtNo = position.courtNo;
    match.scheduledAt = stamp(position.minute);
  }
  if (state === '488') {
    conflicting.teamAId = match.teamAId;
    conflicting.teamBId = '1-team-3';
  }
  if (state === '490') {
    option.matchNo = 130;
  }
  if (state === '494-division') other.scheduledAt = eventTimestamp(secondDay.date, 985);
  const data = buildScheduleInspection({ stages, matches, resources: schedule,
    teamNames: new Map(teams.map(team => [team.id, team.name])) }, query.selection);
  const model = buildScheduleEditModel(schedule, stages, matches, fields);
  // Preview the board's expected confirmation counts with chronological fixture numbering.
  if (state === '485' || state === '510') model.numbering.unordered = 1;
  if (state === '490' || state === '494-renumber') model.numbering.unordered = 2;
  if (!['485', '490', '494-renumber', '510'].includes(state)) model.numbering.unordered = 0;
  const preview: ScheduleEditPreview = { editing: !['490', '493', '494', '494-division', '494-renumber', 'blocked'].includes(state) };
  if (['484', '492', '509'].includes(state)) {
    preview.drag = { id: match.id, target: `${position.dayId}:${position.courtNo}:${position.minute}` };
  }
  if (state === '485' || state === '510') preview.notice = { message: '場次 10 已移到 場地 4 · 09:50',
    undo: { kind: 'move', match: model.byId[match.id], position: { dayId: firstDay.id, courtNo: 2, minute: 535 } } };
  if (state === '486') preview.dialog = {
    kind: 'swap', revision: 1, command: { kind: 'swap', match: model.byId[match.id], other: { ...model.byId[other.id],
      position: { dayId: firstDay.id, courtNo: 3, minute: 590 } } },
  };
  if (state === '487') preview.dialog = {
    kind: 'conflict', revision: 1, command: { kind: 'move', match: model.byId[match.id], position },
    conflicts: ['公開07 在 12/12 09:50 同時有兩場：場次 10（場地 4）、場次 18（場地 2）'],
  };
  if (lockSample) preview.lockMenu = true;
  if (state === '494-renumber') preview.dialog = { kind: 'renumber', revision: 1 };
  const counts = scheduleEditCounts(Object.values(model.byId), query.divisionId);
  const confirmation = state.startsWith('49') && ['493', '494', '494-division'].includes(state)
    ? scheduleRegenerateConfirm(overview, division ? { divisionId: '1' } : { mode: 'all' }, {
      lockedMatchCount: counts.lockedMatchCount, adjustedMatchCount: counts.adjustedUnlockedCount,
    }) : null;
  const blocked: BlockingLockedMatch[] = state === 'blocked' ? [
    { matchId: '1', matchNo: 1, divisionId: '1', divisionName: '公開組', reason: '階段先後' },
    { matchId: '2', matchNo: 2, divisionId: '1', divisionName: '公開組', reason: '排不進' },
  ] : [];
  const conflicts = scheduleConflictCounts(data.conflicts, matches, stages);
  return { rail, overview, schedule, data, query, model, preview, confirmation, blocked, conflicts };
}
