import { describe, expect, it } from 'vitest';

import type { StageConfig } from '@/lib/engine';
import { tiebreakWords } from '@/lib/stages/ranking-text';
import { buildStageSummary } from '@/lib/stages/summary';
import { TIEBREAKERS } from '@/lib/stages/summary';

import {
  currentTiebreakHint,
  deriveAutoBlocks,
  describeRegistrationLines,
  type RulesDivisionInput,
  type RulesSourceInput,
} from './derive';
import { toPublicStageConfig, whitelistStageConfig } from './public-input';

const TIMED = { mode: 'timed', minutes: 30, bufferMinutes: 10 } as const;

function stage(order: number, config: Partial<StageConfig> & Pick<StageConfig, 'format'>, name = `第 ${order} 階段`) {
  return {
    id: `s-${order}-${config.format}`,
    divisionId: 'ignored',
    stageOrder: order,
    name,
    format: config.format,
    config: { pointsToWin: 13, time: TIMED, ...config } as StageConfig,
  };
}

function division(order: number, name: string, extra: Partial<RulesDivisionInput> = {}): RulesDivisionInput {
  return {
    order,
    name,
    teamCap: null,
    playFormat: null,
    playFormatCustom: null,
    targetDistance: null,
    days: [],
    stages: [],
    teamCount: null,
    ...extra,
  };
}

function source(extra: Partial<RulesSourceInput> = {}): RulesSourceInput {
  return {
    tournament: { name: '春季盃', venue: '台北滾球場', units: {} },
    registration: null,
    awardRule: null,
    eventDays: null,
    divisions: null,
    ...extra,
  };
}

const ALL_TIEBREAK_WORDS = [
  ...new Set([
    ...TIEBREAKERS,
    ...tiebreakWords('diff-v1'),
    ...tiebreakWords('h2h-diff-v1'),
    ...tiebreakWords('h2h-ratio-v1'),
    '比序',
  ]),
];

describe('deriveAutoBlocks — units and venue', () => {
  it('lists 指導/主辦/承辦 in 二 and 協辦/贊助 in 三, omitting empty categories', () => {
    const auto = deriveAutoBlocks(
      source({
        tournament: {
          name: 'x',
          venue: null,
          units: { host: ['A 協會', 'B 協會'], supervisor: ['體育署'], coHost: ['C 公司'], sponsor: [] },
        },
      }),
    );
    expect(auto.organizers?.lines).toEqual(['指導單位：體育署', '主辦單位：A 協會、B 協會']);
    expect(auto.coHosts?.lines).toEqual(['協辦單位：C 公司']);
    expect(auto.venue).toBeNull();
  });

  it('gives no block for empty categories and shows the venue', () => {
    const auto = deriveAutoBlocks(source());
    expect(auto.organizers).toBeNull();
    expect(auto.coHosts).toBeNull();
    expect(auto.venue?.lines).toEqual(['台北滾球場']);
  });

  it('never fills text-only chapters', () => {
    const auto = deriveAutoBlocks(source());
    for (const key of ['purpose', 'regulations', 'penalties', 'appeals', 'supplementary'] as const) {
      expect(auto[key]).toBeNull();
    }
  });
});

describe('deriveAutoBlocks — dates and times', () => {
  const eventDays = [
    { date: '2026-11-29', startMinute: 540, endMinute: 1020 },
    { date: '2026-11-28', startMinute: 510, endMinute: 1080 },
  ];

  it('gives the range and the divisions that play each day', () => {
    const auto = deriveAutoBlocks(
      source({
        eventDays,
        divisions: [
          division(2, '女子組', { days: [{ date: '2026-11-28', windows: [{ start: 780, end: 1020 }] }] }),
          division(1, '公開組', {
            days: [
              { date: '2026-11-28', windows: [{ start: 510, end: 1080 }] },
              { date: '2026-11-29', windows: [{ start: 540, end: 1020 }] },
            ],
          }),
        ],
      }),
    );
    expect(auto.dates?.lines).toEqual([
      '2026 年 11 月 28 日（六） 至 2026 年 11 月 29 日（日）',
      '11 月 28 日（六）：公開組、女子組',
      '11 月 29 日（日）：公開組',
    ]);
  });

  it('lists the start time per day and a division window that differs from the venue day', () => {
    const auto = deriveAutoBlocks(
      source({
        eventDays,
        divisions: [
          division(1, '公開組', { days: [{ date: '2026-11-28', windows: [{ start: 510, end: 1080 }] }] }),
          division(2, '女子組', {
            days: [{ date: '2026-11-28', windows: [{ start: 780, end: 1020 }, { start: 1080, end: 1140 }] }],
          }),
        ],
      }),
    );
    expect(auto.times?.lines).toEqual([
      '11 月 28 日（六） 08:30 開始（女子組 13:00–17:00、18:00–19:00）',
      '11 月 29 日（日） 09:00 開始',
    ]);
  });

  it('has no 四/五 block when eventDays is null or empty', () => {
    const divisions = [division(1, 'A', { days: [{ date: '2026-11-28', windows: [] }] })];
    for (const days of [null, []]) {
      const auto = deriveAutoBlocks(source({ eventDays: days, divisions }));
      expect(auto.dates).toBeNull();
      expect(auto.times).toBeNull();
    }
  });

  it('still lists dates when divisions are hidden', () => {
    const auto = deriveAutoBlocks(source({ eventDays, divisions: null }));
    expect(auto.dates?.lines).toHaveLength(1);
    expect(auto.times?.lines).toHaveLength(2);
  });
});

describe('deriveAutoBlocks — eligibility', () => {
  it('lists play format, cap and distance, omitting what is missing', () => {
    const auto = deriveAutoBlocks(
      source({
        divisions: [
          division(3, '空白組'),
          division(2, '混合組', { playFormat: 'custom', playFormatCustom: '混合 3 對 3' }),
          division(1, '公開組', {
            playFormat: 'triples',
            teamCap: 32,
            targetDistance: { min: 6, max: 10 },
          }),
          division(4, '雙人組', { playFormat: 'doubles', targetDistance: { min: 8, max: 8 } }),
          division(5, '上限組', { teamCap: 16 }),
        ],
      }),
    );
    expect(auto.eligibility?.lines).toEqual([
      '（一）公開組：3 對 3，上限 32 隊，目標球距離 6～10 公尺',
      '（二）混合組：混合 3 對 3',
      '（三）雙人組：2 對 2，目標球距離 8 公尺',
      '（四）上限組：上限 16 隊',
    ]);
  });

  it('is null with no divisions or nothing filled', () => {
    expect(deriveAutoBlocks(source({ divisions: null })).eligibility).toBeNull();
    expect(deriveAutoBlocks(source({ divisions: [division(1, 'A')] })).eligibility).toBeNull();
    // A custom format without text shows nothing rather than "null".
    expect(
      deriveAutoBlocks(source({ divisions: [division(1, 'A', { playFormat: 'custom', playFormatCustom: null })] })).eligibility,
    ).toBeNull();
  });
});

describe('deriveAutoBlocks — registration', () => {
  const registration = (extra: object) => ({ deadline: null, url: null, contacts: [], entryFee: null, ...extra });

  it('lists deadline, url, fee and 0 to 3 contacts', () => {
    const auto = deriveAutoBlocks(
      source({
        registration: registration({
          deadline: '2026-11-20',
          url: 'https://example.com/r',
          entryFee: '每隊 1,800 元',
          contacts: [
            { name: '風松君', phone: '0912-345-678', email: 'ming@example.com' },
            { name: '李小華', phone: null, email: null },
          ],
        }),
      }),
    );
    expect(auto.registration?.lines).toEqual([
      '報名期限：2026 年 11 月 20 日（五）止',
      '報名連結：https://example.com/r',
      '費用：每隊 1,800 元',
      '聯絡人：風松君（電話 0912-345-678、Email ming@example.com）',
      '聯絡人：李小華',
    ]);
  });

  it('is null when registration is null (hidden) or entirely empty', () => {
    expect(deriveAutoBlocks(source({ registration: null })).registration).toBeNull();
    expect(deriveAutoBlocks(source({ registration: registration({}) })).registration).toBeNull();
    expect(deriveAutoBlocks(source({ registration: registration({ entryFee: null }) })).registration).toBeNull();
  });
});

describe('deriveAutoBlocks — awards', () => {
  it('describes the rule, and each division when the organizer knows the field size', () => {
    const rule = [
      { minTeams: 3, places: 1 },
      { minTeams: 6, places: 2 },
    ];
    const auto = deriveAutoBlocks(
      source({ awardRule: rule, divisions: [division(1, '公開組', { teamCount: 8 }), division(2, '女子組', { teamCount: 2 })] }),
    );
    expect(auto.awards?.lines).toEqual([
      '3–5 隊取 1 名',
      '6 隊以上取 2 名',
      '公開組：本組 8 隊，取前 2 名',
      '女子組：本組 2 隊，不頒獎',
    ]);
  });

  it('does not mention team counts on the public side and is null without a rule', () => {
    const rule = [{ minTeams: 3, places: 1 }];
    expect(deriveAutoBlocks(source({ awardRule: rule, divisions: [division(1, 'A')] })).awards?.lines).toEqual([
      '3 隊以上取 1 名',
    ]);
    expect(deriveAutoBlocks(source({ awardRule: null })).awards).toBeNull();
  });
});

describe('deriveAutoBlocks — competition (chapter 九)', () => {
  const full = (): RulesDivisionInput[] => [
    division(1, '公開組', {
      stages: [
        stage(2, { format: 'double_elim', grandFinal: 'reset', advanceCount: null }, '決賽'),
        stage(1, { format: 'round_robin', groupCount: 4, advanceCount: 8, tiebreakRule: 'h2h-ratio-v1' }, '預賽'),
      ],
    }),
    division(2, '女子組', { stages: [stage(1, { format: 'swiss', roundCount: 5, advanceCount: null })] }),
    division(3, '空組'),
  ];

  function competitionLines(divisions = full()) {
    return deriveAutoBlocks(source({ divisions })).competition?.lines ?? [];
  }

  it('keeps the existing chapter lines when a forfeit score is absent', () => {
    expect(competitionLines()).toMatchInlineSnapshot(`
      [
        "（一）公開組",
        "　第 1 階段：預賽（分組循環）",
        "　　分成 4 組，同組每隊互打一場，依成績排名。",
        "　　分組：4 組",
        "　　分數：先拿到 13 分者勝",
        "　　時間：每場限時 30 分鐘搶 13 分，時間到得分高者勝，同分加賽一局。",
        "　　晉級：前 8 名晉級 決賽",
        "　第 2 階段：決賽（雙敗淘汰）",
        "　　輸兩場才淘汰；勝部冠軍和敗部冠軍打冠軍賽。",
        "　　輪次：輪數依參賽隊數決定，不足的位置輪空",
        "　　分數：先拿到 13 分者勝",
        "　　時間：每場限時 30 分鐘搶 13 分，時間到得分高者勝，同分加賽一局。",
        "　　晉級：成績即為最終名次",
        "　　冠軍賽：敗部需連勝兩場",
        "（二）女子組",
        "　第 1 階段：第 1 階段（瑞士制）",
        "　　每輪和成績相近的隊伍對戰，不會碰到同一隊兩次；輸了不淘汰，打完全部輪次依成績排名。",
        "　　輪次：共 5 輪",
        "　　分數：先拿到 13 分者勝",
        "　　時間：每場限時 30 分鐘搶 13 分，時間到得分高者勝，同分加賽一局。",
        "　　晉級：成績即為最終名次",
      ]
    `);
  });

  it.each([undefined, 3])('adds exactly one forfeit score line after the matching stage items (%s)', (forfeitLoseScore) => {
    const divisions = full();
    const { config } = divisions[0].stages[0];
    config.forfeitWinScore = 7;
    if (forfeitLoseScore !== undefined) config.forfeitLoseScore = forfeitLoseScore;
    const expected = competitionLines();
    expected.splice(expected.indexOf('　　冠軍賽：敗部需連勝兩場'), 0, `　　棄權比分：勝方 7 分、棄權方 ${forfeitLoseScore ?? 0} 分`);
    expect(competitionLines(divisions)).toEqual(expected);
  });

  it.each([0, -1, 7.5, Infinity, 14, 13])('omits a forfeit score of %s', (forfeitWinScore) => {
    const divisions = full();
    divisions[0].stages[0].config.forfeitWinScore = forfeitWinScore;
    expect(competitionLines(divisions)).toEqual(competitionLines());
  });

  it('omits the forfeit line when the stage target is not finite', () => {
    const divisions = full();
    const { config } = divisions[0].stages[0];
    config.pointsToWin = Infinity;
    const expected = competitionLines(divisions);
    config.forfeitWinScore = 7;
    expect(competitionLines(divisions)).toEqual(expected);
  });

  it('B4 omits bye overrides on an old Swiss rule when deriving from organizer settings', () => {
    const divisions = full();
    const swiss = divisions.flatMap(({ stages }) => stages).find(({ config }) => config.format === 'swiss')!;
    swiss.config.tiebreakRule = 'swiss-v2:ow.oow.pd;self=virtual;opp=full';
    const expected = competitionLines(divisions);
    swiss.config.byeLoseScore = 5;
    expect(competitionLines(divisions)).toEqual(expected);
  });

  it('lists each division with stages in order, with format line and items', () => {
    const lines = deriveAutoBlocks(source({ divisions: full() })).competition?.lines ?? [];
    expect(lines[0]).toBe('（一）公開組');
    expect(lines[1]).toBe('　第 1 階段：預賽（分組循環）');
    expect(lines).toContain('　　分成 4 組，同組每隊互打一場，依成績排名。');
    expect(lines).toContain('　　分數：先拿到 13 分者勝');
    expect(lines).toContain('　　晉級：前 8 名晉級 決賽');
    expect(lines.indexOf('　第 2 階段：決賽（雙敗淘汰）')).toBeGreaterThan(1);
    expect(lines).toContain('（二）女子組');
    expect(lines.some((line) => line.includes('空組'))).toBe(false);
  });

  it('prints the complete fixed-ends Swiss rules for chapter nine', () => {
    const divisions = [division(1, '公開組', {
      stages: [
        stage(1, { format: 'swiss', roundCount: 3, advanceCount: 16, time: { mode: 'ends', endsLimit: 7, minutesPerEnd: 6, bufferMinutes: 8 } }, '瑞士制'),
        stage(2, { format: 'single_elim', advanceCount: null }, '16 強淘汰'),
      ],
    })];
    const lines = deriveAutoBlocks(source({ divisions })).competition?.lines ?? [];
    const swiss = lines.slice(0, lines.indexOf('　第 2 階段：16 強淘汰（單敗淘汰）'));

    expect(swiss).toContain('　　每輪和成績相近的隊伍對戰，不會碰到同一隊兩次；輸了不淘汰，打完全部輪次依成績排名。');
    expect(swiss).toContain('　　時間：每場 7 局搶 13 分，局數到得分高者勝，同分加賽一局。');
    expect(swiss).toContain('　　晉級：前 16 名晉級 16 強淘汰');
    expect(swiss).toContain('　　分數：先拿到 13 分者勝');
    expect(lines).toContain('　　晉級：成績即為最終名次');
    expect(lines).not.toContain('　　晉級：這是最後一個階段，成績即為最終名次');
    expect(lines.some((line) => line.startsWith('　　場地：'))).toBe(false);
  });

  it('includes the grand final rule for double elimination', () => {
    const lines = deriveAutoBlocks(source({ divisions: full() })).competition?.lines ?? [];
    expect(lines).toContain('　　冠軍賽：敗部需連勝兩場');
  });

  it('contains none of the tiebreak words', () => {
    const text = (deriveAutoBlocks(source({ divisions: full() })).competition?.lines ?? []).join('\n');
    expect(text.length).toBeGreaterThan(0);
    const withoutScoringPhrases = text.replaceAll('得分高者勝', '').replaceAll('同分加賽一局', '');
    for (const word of ALL_TIEBREAK_WORDS) expect(withoutScoringPhrases).not.toContain(word);
  });

  it('is null with null divisions or when no division has a stage', () => {
    expect(deriveAutoBlocks(source({ divisions: null })).competition).toBeNull();
    expect(deriveAutoBlocks(source({ divisions: [division(1, 'A')] })).competition).toBeNull();
  });

  it('gives identical formatLine/items/grandFinal for the full and the whitelisted config', () => {
    const configs: StageConfig[] = [
      {
        format: 'double_elim',
        pointsToWin: 13,
        forfeitWinScore: 7,
        forfeitLoseScore: 3,
        time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
        grandFinal: 'reset',
        placementRule: 'standard',
        pairingRule: 'cross',
        byeRule: 'top-seed',
        tieMode: 'playoff',
        placementScope: 2,
        advanceCount: 4,
        groupAdvanceCounts: [2, 2],
        groupCount: 2,
        tiebreakRule: 'h2h-diff-v1',
        crossGroupRule: 'x',
        finalRankingRule: 'y',
        groupMethod: 'seed',
        sameUnit: 'separate',
      } as unknown as StageConfig,
      { format: 'round_robin', pointsToWin: 11, time: { mode: 'open', minutes: 45, bufferMinutes: 5 }, groupCount: 3, advanceCount: 6, tiebreakRule: 'h2h-ratio-v1' },
      { format: 'swiss', pointsToWin: 13, time: TIMED, roundCount: 4, advanceCount: null },
      { format: 'group_double_elim', pointsToWin: 13, time: TIMED, groupCount: 2, advanceCount: 4 },
      { format: 'single_elim', pointsToWin: 13, time: TIMED, advanceCount: null },
    ];

    for (const config of configs) {
      const whitelisted = toPublicStageConfig(config);
      expect(whitelisted).not.toBeNull();
      const base = { id: 's', divisionId: 'd', stageOrder: 1, name: 'n', format: config.format, status: 'draft' as const };
      const a = buildStageSummary({ ...base, config });
      const b = buildStageSummary({ ...base, config: whitelisted! });
      expect(b.formatLine).toBe(a.formatLine);
      expect(b.items).toEqual(a.items);
      expect(b.grandFinal?.label).toBe(a.grandFinal?.label);
      expect(whitelistStageConfig(config)).not.toHaveProperty('tiebreakRule');
      expect(competitionLines([division(1, '公開組', { stages: [{ ...base, config: whitelisted! }] })]))
        .toEqual(competitionLines([division(1, '公開組', { stages: [{ ...base, config }] })]));
    }
  });

  it('sorts divisions by order, not by input position, and ignores supplied ids', () => {
    const a = division(2, '乙組', { stages: [{ ...stage(1, { format: 'single_elim', advanceCount: null }), divisionId: 'same' }] });
    const b = division(1, '甲組', { stages: [{ ...stage(1, { format: 'swiss', roundCount: 3, advanceCount: null }), divisionId: 'same' }] });
    const lines = deriveAutoBlocks(source({ divisions: [a, b] })).competition?.lines ?? [];
    expect(lines[0]).toBe('（一）甲組');
    expect(lines.indexOf('（二）乙組')).toBeGreaterThan(0);
    // Each division keeps only its own stage.
    expect(lines.filter((line) => line.includes('瑞士制'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('單敗淘汰'))).toHaveLength(1);
  });
});

describe('currentTiebreakHint', () => {
  it('shows the current ranking of each league stage, for the editor only', () => {
    const hint = currentTiebreakHint([
      division(1, '公開組', { stages: [stage(1, { format: 'round_robin', groupCount: 2, advanceCount: null, tiebreakRule: 'h2h-diff-v1' })] }),
      division(2, '淘汰組', { stages: [stage(1, { format: 'single_elim', advanceCount: null })] }),
    ]);
    expect(hint).toContain('目前賽制的比序：公開組：');
    expect(hint).toContain('積分、相關積分、相關分差、相關得分、加賽');
    expect(hint).not.toContain('淘汰組');
    expect(hint).toContain('在賽制設定修改');
  });

  it('is null without divisions or league stages', () => {
    expect(currentTiebreakHint(null)).toBeNull();
    expect(currentTiebreakHint([division(1, 'A')])).toBeNull();
  });
});

describe('describeRegistrationLines (#14 B6)', () => {
  it('gives chapter 八 the same text as the auto block, with each line typed', () => {
    const registration = {
      deadline: '2026-11-20',
      url: 'https://example.com/form',
      entryFee: '1800 元',
      contacts: [{ name: '王', phone: '02-1234-5678', email: 'a@example.com' }, { name: '李', phone: null, email: null }],
    };
    const lines = describeRegistrationLines(registration);
    const auto = deriveAutoBlocks({
      tournament: { name: 'x', venue: null, units: {} },
      registration,
      awardRule: null,
      eventDays: null,
      divisions: null,
    });

    expect(lines.map((line) => line.kind)).toEqual(['deadline', 'url', 'fee', 'contact', 'contact']);
    expect(lines.map((line) => line.text)).toEqual(auto.registration?.lines);
    expect(lines[1]).toMatchObject({ kind: 'url', url: 'https://example.com/form' });
    expect(lines[3]).toMatchObject({ text: '聯絡人：王（電話 02-1234-5678、Email a@example.com）' });
  });
});

