import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PublicSchedule } from '@/app/p/[slug]/PublicSchedule';
import type { StageRecord, MatchRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const stage: StageRecord = {
  id: 'stage-synthetic',
  divisionId: 'division-synthetic',
  stageOrder: 1,
  name: '預賽',
  format: 'round_robin',
  config: {
    format: 'round_robin',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    advanceCount: null,
  },
  status: 'active',
};

const match: MatchRecord = {
  id: 'match-synthetic',
  stageId: stage.id,
  matchKey: 'rr:r1:m1',
  roundNo: 1,
  groupNo: null,
  teamAId: 'team-a',
  teamBId: 'team-b',
  scoreA: null,
  scoreB: null,
  matchNo: 1,
  courtNo: 1,
  scheduledAt: '2026-09-07T09:00:00+08:00',
  exactTime: true,
  conditional: false,
  status: 'pending',
};

describe('public reliability observer markup contract', () => {
  it('renders a division label outside the exact inner SYN-A vs SYN-B pairing', () => {
    const html = renderToStaticMarkup(createElement(PublicSchedule, {
      stages: [stage],
      matches: [match],
      teams: [
        { id: 'team-a', divisionId: stage.divisionId, name: 'SYN-A', org: null, seed: 1, teamNo: 1, ...EMPTY_TEAM_STAFF },
        { id: 'team-b', divisionId: stage.divisionId, name: 'SYN-B', org: null, seed: 2, teamNo: 2, ...EMPTY_TEAM_STAFF },
      ],
      divisions: [{ id: stage.divisionId, divisionOrder: 1, name: '公開組' }],
      selectedDivisionId: null,
      selectedDayDate: null,
      courtCount: 1,
      eventDate: '2026-09-07',
    }));

    expect(html).toMatch(/<th[^>]*>時間<\/th><th[^>]*>場地<\/th><th[^>]*>對戰<\/th><th[^>]*>比分<\/th>/);
    expect(html).toMatch(/<td[^>]*><span[^>]*>(?:<span[^>]*>場次 1<\/span>)?<span[^>]*>公開組<\/span><span[^>]*>SYN-A<span[^>]*>vs<\/span>SYN-B<\/span><\/span><\/td>/);
    expect(html.replace(/<[^>]+>/g, '').replace(/\s+/g, '')).toContain('公開組SYN-AvsSYN-B');
  });
});
