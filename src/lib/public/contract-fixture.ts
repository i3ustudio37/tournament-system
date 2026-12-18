/**
 * 契約測試用的固定快照：一場已公開、一個組別、兩個階段的賽事。
 *
 * - 預賽：4 隊單循環，前 2 名晉級；第 1、2 輪已完成，第 3 輪未打（名次暫定）。
 * - 決賽：單淘汰，對陣雙方都還是晉級佔位（待定）。
 * - 另有一個不在賽程組別清單裡的階段與隊伍，公開頁不顯示，API 也不能輸出。
 *
 * 刻意塞進不該外洩的欄位（`ownerId`、`endScores`、`stages.config` 本身），用來證明
 * 序列化是白名單。
 *
 * #14：組別帶規程資訊（`details`），`fixtureRules()` 是同一場賽事已公開的規程，由
 * `get_public_rules_v1` 形狀的 JSON 經公開端同一條純函式管線（parse → derive →
 * render）組成；JSON 刻意多帶 `revision`、`hidden`、`owner_id`、`content_updated_at`
 * 等不該出現的東西，證明它們不會進契約。
 */

import { deriveAutoBlocks } from '@/lib/rules/derive';
import { parsePublicRulesJson } from '@/lib/rules/public-input';
import { buildRenderedRules } from '@/lib/rules/render-model';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

import type { PublicBoardSnapshot } from './contract/to-v1';
import type { PublicRules } from './rules';

const STAGE_TIME = { mode: 'timed', minutes: 30, bufferMinutes: 10 } as const;

export const FIXTURE_STAGES: StageRecord[] = [
  {
    id: 'stage-rr',
    divisionId: 'div-1',
    stageOrder: 1,
    name: '預賽',
    format: 'round_robin',
    config: { format: 'round_robin', pointsToWin: 13, time: STAGE_TIME, advanceCount: 2 },
    status: 'active',
  },
  {
    id: 'stage-ko',
    divisionId: 'div-1',
    stageOrder: 2,
    name: '決賽',
    format: 'single_elim',
    config: { format: 'single_elim', pointsToWin: 13, time: STAGE_TIME, advanceCount: null, placementScope: 2 },
    status: 'draft',
  },
  {
    id: 'stage-orphan',
    divisionId: 'div-gone',
    stageOrder: 1,
    name: '不屬於任何組別',
    format: 'round_robin',
    config: { format: 'round_robin', pointsToWin: 13, time: STAGE_TIME, advanceCount: null },
    status: 'active',
  },
];

function rr(
  key: string,
  round: number,
  teamAId: string,
  teamBId: string,
  score: [number, number] | null,
  minute: number,
  matchNo: number,
): MatchRecord & { endScores: unknown } {
  return {
    id: `m-${key}`,
    stageId: 'stage-rr',
    matchKey: key,
    roundNo: round,
    groupNo: null,
    teamAId,
    teamBId,
    scoreA: score?.[0] ?? null,
    scoreB: score?.[1] ?? null,
    matchNo,
    courtNo: (matchNo % 2) + 1,
    scheduledAt: new Date(Date.parse('2026-08-01T01:00:00Z') + minute * 60_000).toISOString(),
    actualStartedAt: score === null ? null : new Date(Date.parse('2026-08-01T01:00:00Z') + minute * 60_000).toISOString(),
    exactTime: true,
    conditional: false,
    status: score === null ? 'pending' : 'done',
    // Must never reach the API.
    endScores: score === null ? null : [[score[0], score[1]]],
  };
}

export const FIXTURE_MATCHES: MatchRecord[] = [
  rr('rr:g1:r1:m1', 1, 'team-1', 'team-4', [13, 5], 0, 1),
  rr('rr:g1:r1:m2', 1, 'team-2', 'team-3', [13, 11], 0, 2),
  rr('rr:g1:r2:m1', 2, 'team-1', 'team-3', [13, 8], 40, 3),
  rr('rr:g1:r2:m2', 2, 'team-4', 'team-2', [7, 13], 40, 4),
  rr('rr:g1:r3:m1', 3, 'team-1', 'team-2', null, 80, 5),
  rr('rr:g1:r3:m2', 3, 'team-3', 'team-4', null, 80, 6),
  {
    id: 'm-se:r1:m1',
    stageId: 'stage-ko',
    matchKey: 'se:r1:m1',
    roundNo: 1,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: 7,
    courtNo: 1,
    scheduledAt: '2026-08-01T03:20:00.000Z',
    actualStartedAt: null,
    exactTime: false,
    conditional: false,
    status: 'pending',
  },
  {
    id: 'm-orphan',
    stageId: 'stage-orphan',
    matchKey: 'rr:g1:r1:m1',
    roundNo: 1,
    groupNo: null,
    teamAId: 'team-orphan',
    teamBId: 'team-1',
    scoreA: null,
    scoreB: null,
    matchNo: 99,
    courtNo: 2,
    scheduledAt: '2026-08-01T01:00:00.000Z',
    exactTime: true,
    conditional: false,
    status: 'pending',
  },
];

function team(id: string, teamNo: number, name: string, extra: Partial<typeof EMPTY_TEAM_STAFF> = {}) {
  return {
    id,
    divisionId: id === 'team-orphan' ? 'div-gone' : 'div-1',
    name,
    org: teamNo === 1 ? '雲杏市滾球協會' : null,
    seed: teamNo <= 2 ? teamNo : null,
    teamNo,
    ...EMPTY_TEAM_STAFF,
    ...extra,
  };
}

export function fixtureBoard(): PublicBoardSnapshot {
  return {
    tournament: {
      id: '7a1f0c1e-0000-4000-8000-000000000001',
      name: '2026 夏季公開賽',
      venue: '河濱滾球場',
      publicSlug: '2026-open-k3m9px',
      units: { sponsor: ['E 公司'], supervisor: ['雲月運動推廣處'] },
      // Not part of `PublicTournament`; proves the serializer is a whitelist.
      ...({ ownerId: 'owner-should-not-leak', isPublic: true, publishedAt: '2026-07-01T00:00:00Z', scheduleRevision: 7 } as object),
    } as PublicBoardSnapshot['tournament'],
    teams: [
      team('team-3', 3, '丙隊', { member1: '陳三' }),
      team('team-1', 1, '甲隊', { leader: '風杏君', coach: '風雲君', member1: '張一', member3: '林三' }),
      team('team-2', 2, '乙隊'),
      team('team-4', 4, '丁隊'),
      team('team-orphan', 1, '孤兒隊'),
    ],
    stages: FIXTURE_STAGES,
    matches: FIXTURE_MATCHES,
    entries: ['team-1', 'team-2', 'team-3', 'team-4'].map((teamId, index) => ({
      stageId: 'stage-rr',
      teamId,
      groupNo: null,
      seedInStage: index + 1,
    })),
    schedule: {
      days: [
        {
          id: 'day-1',
          date: '2026-08-01',
          dayOrder: 1,
          startMinute: 540,
          endMinute: 1080,
          breaks: [{ startMinute: 720, durationMinutes: 60, label: '午休' }],
        },
      ],
      courts: [
        { id: 'court-2', courtNo: 2, name: null },
        { id: 'court-1', courtNo: 1, name: '中央球場' },
      ],
      divisions: [
        {
          id: 'div-1',
          divisionOrder: 1,
          name: '公開組',
          courtNos: [1, 2],
          dayIndexes: [0],
          dayWindows: [{ eventDayId: 'day-1', startMinute: null, endMinute: null }],
          details: {
            teamCap: 16,
            playFormat: 'custom',
            playFormatCustom: '混合 3 對 3',
            targetDistanceMin: 6,
            targetDistanceMax: 10,
          },
        },
      ],
    },
    readAt: '2026-08-01T03:00:00.000Z',
  };
}

/** `get_public_rules_v1` output for the fixture tournament (chapters 十、十一、十二 hidden, so absent). */
export function fixtureRulesJson(): Record<string, unknown> {
  return {
    tournament: {
      code: '2026-open-k3m9px',
      name: '2026 夏季公開賽',
      venue: '河濱滾球場',
      units: { supervisor: ['雲月運動推廣處'], sponsor: ['E 公司'] },
      // Not in the RPC whitelist; proves the parser and the contract ignore it.
      owner_id: 'owner-should-not-leak',
    },
    registration: {
      deadline: '2026-07-20',
      url: 'https://forms.example.com/summer-open',
      contacts: [
        { name: '陳幹事', phone: '02-2345-6789', email: 'open@example.com.tw' },
        { name: '林幹事', phone: null, email: null },
      ],
      entryFee: '每隊 1,800 元',
    },
    awardRule: [{ minTeams: 3, places: 1 }, { minTeams: 8, places: 3 }],
    eventDays: [{ date: '2026-08-01', startMinute: 540, endMinute: 1080 }],
    divisions: [
      {
        order: 1,
        name: '公開組',
        teamCap: 16,
        playFormat: 'custom',
        playFormatCustom: '混合 3 對 3',
        targetDistanceMin: 6,
        targetDistanceMax: 10,
        days: [{ date: '2026-08-01', windows: [{ start: 540, end: 1080 }] }],
        stages: [
          { stageOrder: 1, name: '預賽', config: { format: 'round_robin', pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 10 }, advanceCount: 2 } },
          { stageOrder: 2, name: '決賽', config: { format: 'single_elim', pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 10 }, advanceCount: null } },
        ],
      },
    ],
    rules: {
      sections: [
        { key: 'purpose', title: null, body: '推廣法式滾球運動。', hidden: false },
        { key: 'organizers', title: null, body: '' },
        { key: 'coHosts', title: null, body: '' },
        { key: 'dates', title: null, body: '' },
        { key: 'times', title: null, body: '' },
        { key: 'venue', title: null, body: '' },
        { key: 'eligibility', title: null, body: '每隊 3 至 4 人。' },
        { key: 'registration', title: '報名方式', body: '逾期不受理。' },
        { key: 'competition', title: null, body: '' },
        { key: 'awards', title: null, body: '' },
        { key: 'supplementary', title: null, body: '本規程如有未盡事宜，得隨時修正公布之。' },
        { key: 'custom:7f3a9c21', title: '附件：個人資料提供同意書', body: '本人同意提供個人資料。\n簽名：＿＿＿＿' },
      ],
      updatedAt: '2026-07-01T08:30:00+00:00',
      revision: 12,
      content_updated_at: '2026-07-01T08:30:00+00:00',
    },
    published: true,
  };
}

/** The fixture tournament's published rules, as `readPublicRules` returns them. */
export function fixtureRules(): PublicRules {
  const input = parsePublicRulesJson(fixtureRulesJson());

  if (input === null) throw new Error('fixture rules JSON no longer parses');

  return {
    ...input,
    rendered: buildRenderedRules({
      document: input.document,
      auto: deriveAutoBlocks(input.source),
      title: input.name,
      updatedAt: input.updatedAt,
      awardRule: input.source.awardRule,
    }),
  };
}
