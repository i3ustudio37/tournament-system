import { fixtureCourts } from '@/lib/divisions/fixtures';
import type { EventSchedule } from '@/lib/divisions/types';
import type { StageRecord } from '@/lib/stages/types';

const time = { mode: 'timed', minutes: 45, extraEnds: 1, bufferMinutes: 5 } as const;
const divisions = ['公開組', 'U13', '長青組', '女子組'].map((name, index) => ({
  id: `division-${index + 1}`, name, divisionOrder: index + 1, courtNos: [], dayIndexes: [0], dayWindows: [],
}));

export const summaryFixture = {
  tournament: { id: 'starfield-summary', name: '星芽盃全國石球錦標賽', teamCount: 51 },
  schedule: {
    days: [{ id: 'starfield-day', date: '2026-12-07', dayOrder: 1, startMinute: 510, endMinute: 1020, breaks: [] }],
    courts: fixtureCourts(10),
    divisions,
  } satisfies EventSchedule,
  teams: [17, 12, 10, 12].flatMap((count, index) =>
    Array.from({ length: count }, () => ({ divisionId: `division-${index + 1}` })),
  ),
  stages: divisions.flatMap(({ id }, index) => index === 0 ? fixtureStages(id, 16) : [{
    id: `${id}-round-robin`,
    divisionId: id,
    stageOrder: 1,
    name: '循環賽',
    format: 'round_robin' as const,
    status: 'draft' as const,
    config: { format: 'round_robin' as const, time, pointsToWin: 13, groupCount: 1, advanceCount: null },
  }]),
};

function fixtureStages(divisionId: string, advanceCount: number): StageRecord[] {
  return [
    {
      id: `${divisionId}-qualifying`, divisionId, stageOrder: 1, name: '預賽', format: 'swiss', status: 'draft',
      config: {
        format: 'swiss', time, pointsToWin: 13, roundCount: 3, advanceCount,
        tiebreakRule: 'swiss-v1:ow.oow.pd.pf.h2h;self=zero;opp=full',
      },
    },
    {
      id: `${divisionId}-final`, divisionId, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'draft',
      config: {
        format: 'single_elim', time, pointsToWin: 13, advanceCount: null,
        placementScope: 4, tieMode: 'playoff', pairingRule: 'draw-v1', byeRule: 'draw',
      },
    },
  ];
}
