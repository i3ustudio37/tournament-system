import type { TournamentIntro } from '@/lib/intro/model';
import { buildTournamentSummary } from '@/lib/stages/summary';
import type { StageRecord } from '@/lib/stages/types';

export const flyerIntro: TournamentIntro = {
  name: '星芽盃全國石球錦標賽',
  code: 'starfield-open',
  venue: '星灣運動園區競技場',
  dates: ['2026-12-07'],
  divisionNames: ['公開組'],
  units: {},
  registration: {
    open: false, opensAt: null, opensImmediately: null, closesAt: null, url: null, entryFee: null,
    contacts: [], phase: 'none',
  },
  rulesPublic: false,
  schedulePublished: false,
  hideAt: null,
  indexable: false,
};

const time = { mode: 'timed', minutes: 45, bufferMinutes: 5 } as const;
export const flyerStages: StageRecord[] = [
  {
    id: 'qualifying', divisionId: 'open', stageOrder: 1, name: '預賽', format: 'swiss', status: 'draft',
    config: { format: 'swiss', roundCount: 3, advanceCount: 16, pointsToWin: 13, time },
  },
  {
    id: 'final', divisionId: 'open', stageOrder: 2, name: '決賽', format: 'single_elim', status: 'draft',
    config: { format: 'single_elim', advanceCount: null, pointsToWin: 13, time },
  },
];

export const flyerStageSummaries = buildTournamentSummary(flyerStages).stages;
