/**
 * 測試用快照：網站凍結的契約樣本（`v1-fixture*.json`），再加上 App 1.1.0 需要的
 * 情境（兩個組別、兩天）。只給測試用，App 本身不匯入。
 */
import type { PublicMatchV1, PublicTournamentV1 } from '@contract/v1';
import fixtureJson from '../../lib/public/contract/__snapshots__/v1-fixture.json';
import swissJson from '../../lib/public/contract/__snapshots__/v1-fixture-swiss.json';

export const fixture = fixtureJson as unknown as PublicTournamentV1;
export const swissFixture = swissJson as unknown as PublicTournamentV1;

export function clone(snapshot: PublicTournamentV1 = fixture): PublicTournamentV1 {
  return JSON.parse(JSON.stringify(snapshot)) as PublicTournamentV1;
}

export function match(overrides: Partial<PublicMatchV1> & { id: string }): PublicMatchV1 {
  return {
    stageId: 'stage-rr',
    matchKey: overrides.id,
    label: '第 1 輪',
    roundNo: 1,
    groupNo: null,
    matchNo: null,
    courtNo: 1,
    teamAId: 'team-1',
    teamBId: 'team-2',
    slotALabel: null,
    slotBLabel: null,
    scoreA: null,
    scoreB: null,
    scheduledAt: '2026-08-01T01:00:00.000Z',
    exactTime: true,
    actualStartedAt: null,
    conditional: false,
    status: 'pending',
    bye: false,
    reserved: false,
    voided: false,
    ...overrides,
  };
}

/** 公開組（第 1 天）＋女子組（第 2 天，循環 2 隊 1 場）。 */
export function twoDivisions(): PublicTournamentV1 {
  const s = clone();
  s.schedule.days.push({ id: 'day-2', date: '2026-08-02', dayOrder: 2, startMinute: 540, endMinute: 1080, breaks: [] });
  s.schedule.divisions.push({
    id: 'div-2',
    divisionOrder: 2,
    name: '女子組',
    courtNos: [2],
    dayIndexes: [1],
    dayWindows: [{ eventDayId: 'day-2', startMinute: null, endMinute: null }],
  });
  const staff = { leader: null, manager: null, coach: null, members: [] };
  s.teams.push(
    { id: 'team-5', divisionId: 'div-2', name: '戊隊', org: 'Kaohsiung Club', seed: null, teamNo: 1, staff },
    { id: 'team-6', divisionId: 'div-2', name: '己隊', org: null, seed: null, teamNo: 2, staff },
  );
  s.stages.push({
    id: 'stage-w',
    divisionId: 'div-2',
    stageOrder: 1,
    name: '女子循環',
    format: 'round_robin',
    formatLabel: '循環',
    status: 'active',
    progress: 'not_started',
  });
  s.matches.push(
    match({
      id: 'm-w1',
      stageId: 'stage-w',
      label: '第 1 輪 第 1 場',
      matchNo: 8,
      courtNo: 2,
      teamAId: 'team-5',
      teamBId: 'team-6',
      scheduledAt: '2026-08-02T01:00:00.000Z',
    }),
  );
  s.results.standings.push({
    stageId: 'stage-w',
    groupNo: null,
    groupLabel: null,
    outstanding: 1,
    guaranteedPlaces: null,
    tiebreakers: ['勝場數'],
    rows: [],
  });
  s.results.champions.push({ divisionId: 'div-2', stageId: null, teamId: null });
  s.summary.push({ ...s.summary[0], divisionId: 'div-2', stages: [] });
  return s;
}

type Region = 'winners' | 'losers' | 'grand_final' | 'placement';

/**
 * 一個淘汰階段（取代樣本的「決賽」）：`rounds` 每一項是一輪的場數。`withBracket`＝#135 上線後
 * 的快照；`false`＝舊伺服器（只有 `label`）。
 */
export function elimination(
  format: 'single_elim' | 'double_elim' | 'group_double_elim',
  rounds: { region?: Region; count: number; label: string; group?: number | null }[],
  withBracket = true,
): PublicTournamentV1 {
  const s = clone();
  s.stages = s.stages.map((st) => (st.id === 'stage-ko' ? { ...st, format } : st));
  s.matches = s.matches.filter((m) => m.stageId !== 'stage-ko');
  const roundNo = new Map<string, number>();
  let n = 0;
  for (const r of rounds) {
    const region = r.region ?? 'winners';
    const key = `${r.group ?? 0}:${region}`;
    const round = (roundNo.get(key) ?? 0) + 1;
    roundNo.set(key, round);
    for (let i = 1; i <= r.count; i++) {
      n += 1;
      const m = match({
        id: `ko-${n}`,
        stageId: 'stage-ko',
        label: `${r.label} 第 ${i} 場`,
        roundNo: round,
        groupNo: r.group ?? null,
        matchNo: 100 + n,
        teamAId: null,
        teamBId: null,
        slotALabel: '待定',
        slotBLabel: '待定',
      });
      if (withBracket) Object.assign(m, { bracket: { region, round, index: i, group: r.group ?? null, roundLabel: r.label } });
      s.matches.push(m);
    }
  }
  return s;
}
