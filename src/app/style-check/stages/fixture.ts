import { NEW_SWISS_TIEBREAK_RULE } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';

export const stages: StageRecord[] = [
  { id: '00000000-0000-4000-8000-000000000101', divisionId: 'synthetic', name: '瑞士預賽',
    stageOrder: 1, format: 'swiss', status: 'active',
    config: { ...defaultStageConfig('swiss'), tiebreakRule: NEW_SWISS_TIEBREAK_RULE, roundCount: 3, advanceCount: 2 } },
  { id: '00000000-0000-4000-8000-000000000102', divisionId: 'synthetic', name: '淘汰決賽',
    stageOrder: 2, format: 'single_elim', status: 'active', config: defaultStageConfig('single_elim') },
];
export const teams = [{ id: 'a', name: '甲隊' }, { id: 'b', name: '乙隊' }, { id: 'c', name: '丙隊' }, { id: 'd', name: '丁隊' }];
export const matches: MatchRecord[] = [
  { id: 'm1', stageId: stages[0].id, matchKey: 'swiss:r1:m1', roundNo: 1, groupNo: null,
    teamAId: 'a', teamBId: 'b', scoreA: 13, scoreB: 7, matchNo: 1, courtNo: 1,
    scheduledAt: '2026-09-22T09:00:00+08:00', exactTime: true, conditional: false, status: 'done' },
  { id: 'm2', stageId: stages[0].id, matchKey: 'swiss:r1:m2', roundNo: 1, groupNo: null,
    teamAId: 'c', teamBId: 'd', scoreA: null, scoreB: null, matchNo: 2, courtNo: 2,
    scheduledAt: '2026-09-22T09:00:00+08:00', exactTime: true, conditional: false, status: 'playing' },
  { id: 'm3', stageId: stages[1].id, matchKey: 'se:r1:m1', roundNo: 1, groupNo: null,
    teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: 3, courtNo: 1,
    scheduledAt: '2026-09-22T10:30:00+08:00', exactTime: false, conditional: false, status: 'pending' },
];
