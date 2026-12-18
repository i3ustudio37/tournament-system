import { describe, expect, it } from 'vitest';

import type { EventSchedule } from '@/lib/divisions/types';

import { deriveAutoBlocks } from './derive';
import { buildOrganizerRulesSource } from './organizer-input';

const schedule: EventSchedule = {
  days: [
    { id: 'd1', date: '2026-11-28', dayOrder: 1, startMinute: 8 * 60 + 30, endMinute: 18 * 60, breaks: [] },
    { id: 'd2', date: '2026-11-29', dayOrder: 2, startMinute: 9 * 60, endMinute: 17 * 60, breaks: [] },
  ],
  courts: [],
  divisions: [
    {
      id: 'women', divisionOrder: 2, name: '女子組', courtNos: [], dayIndexes: [0],
      dayWindows: [{ eventDayId: 'd1', startMinute: 13 * 60, endMinute: null }],
      details: { teamCap: null, playFormat: 'custom', playFormatCustom: '混合 3 對 3', targetDistanceMin: 6, targetDistanceMax: 10 },
    },
    {
      id: 'open', divisionOrder: 1, name: '公開組', courtNos: [], dayIndexes: [0, 1],
      dayWindows: [{ eventDayId: 'd1', startMinute: null, endMinute: null }, { eventDayId: 'd2', startMinute: null, endMinute: null }],
      details: { teamCap: 32, playFormat: 'triples', playFormatCustom: null, targetDistanceMin: null, targetDistanceMax: null },
    },
  ],
};

describe('buildOrganizerRulesSource', () => {
  const source = buildOrganizerRulesSource({
    tournament: { name: '公開賽', venue: '河濱球場', units: { host: ['滾球協會'] } as never },
    schedule,
    stages: [],
    teams: [{ divisionId: 'open' }, { divisionId: 'open' }, { divisionId: 'women' }],
    registration: null,
    awardRule: [{ minTeams: 2, places: 1 }],
  });

  it('orders divisions, counts teams and resolves day windows against the venue', () => {
    expect(source.divisions?.map((division) => [division.name, division.teamCount])).toEqual([['公開組', 2], ['女子組', 1]]);
    expect(source.divisions?.[1].days).toEqual([{ date: '2026-11-28', windows: [{ start: 780, end: 1080 }] }]);
    expect(source.divisions?.[0].days[1]).toEqual({ date: '2026-11-29', windows: [{ start: 540, end: 1020 }] });
    expect(source.divisions?.[1].targetDistance).toEqual({ min: 6, max: 10 });
    expect(source.registration).toEqual({ deadline: null, url: null, contacts: [], entryFee: null });
  });

  it('feeds the shared derive with the organizer’s team counts', () => {
    const auto = deriveAutoBlocks(source);

    expect(auto.eligibility?.lines).toEqual(['（一）公開組：3 對 3，上限 32 隊', '（二）女子組：混合 3 對 3，目標球距離 6～10 公尺']);
    expect(auto.times?.lines[0]).toContain('女子組 13:00');
    expect(auto.awards?.lines).toContain('公開組：本組 2 隊，取前 1 名');
  });
});
