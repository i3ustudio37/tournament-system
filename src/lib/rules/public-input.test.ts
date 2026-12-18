import { describe, expect, it } from 'vitest';

import { deriveAutoBlocks } from './derive';
import { STAGE_CONFIG_PUBLIC_KEYS, parsePublicRulesJson, toPublicStageConfig, whitelistStageConfig } from './public-input';

const json = () => ({
  tournament: { code: 'spring-abc123', name: '春季盃', venue: '台北滾球場', units: { host: ['A 協會'] } },
  registration: { deadline: '2026-11-20', url: 'https://example.com', contacts: [{ name: '王', phone: null, email: null }], entryFee: '1800' },
  awardRule: [{ minTeams: 3, places: 1 }],
  eventDays: [{ date: '2026-11-28', startMinute: 510, endMinute: 1080 }],
  divisions: [
    {
      order: 2,
      name: '女子組',
      teamCap: 8,
      playFormat: 'custom',
      playFormatCustom: '混合 3 對 3',
      targetDistanceMin: 6,
      targetDistanceMax: 10,
      days: [{ date: '2026-11-28', windows: [{ start: 780, end: 1020 }] }],
      stages: [
        { stageOrder: 2, name: '決賽', config: { format: 'single_elim', pointsToWin: 13, forfeitWinScore: 7, time: { mode: 'timed', minutes: 30, bufferMinutes: 10 }, advanceCount: null } },
        { stageOrder: 1, name: '預賽', config: { format: 'round_robin', pointsToWin: 11, time: { mode: 'timed', minutes: 30, bufferMinutes: 10 }, groupCount: 2, advanceCount: 4, tiebreakRule: 'h2h-diff-v1' } },
      ],
    },
    { order: 1, name: '公開組', teamCap: null, playFormat: null, playFormatCustom: null, targetDistanceMin: null, targetDistanceMax: null, days: [], stages: [] },
  ],
  rules: {
    sections: [
      { key: 'purpose', title: '目的', body: '推廣' },
      { key: 'custom:7f3a9c21', title: '附件：同意書', body: 'x' },
    ],
    updatedAt: '2026-10-08T00:00:00Z',
  },
  published: false,
});

describe('parsePublicRulesJson', () => {
  it('B4 carries a stored Swiss bye loss score through public JSON into the competition rules', () => {
    const input = json();
    const stage = {
      stageOrder: 1, name: '瑞士制',
      config: {
        format: 'swiss', pointsToWin: 13, roundCount: 3, advanceCount: null, forfeitWinScore: 11,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
      },
    };
    const lines = (scores: { byeLoseScore?: number }) => {
      const parsed = parsePublicRulesJson({
        ...input, divisions: [{ ...input.divisions[0], stages: [{ ...stage, config: { ...stage.config, ...scores } }] }],
      })!;
      expect(parsed.source.divisions?.[0].stages[0].config).not.toHaveProperty('tiebreakRule');
      return deriveAutoBlocks(parsed.source).competition?.lines ?? [];
    };
    const defaults = lines({});
    const custom = lines({ byeLoseScore: 5 });
    const forfeit = defaults.indexOf('　　棄權比分：勝方 11 分、棄權方 0 分');
    expect(forfeit).toBeGreaterThanOrEqual(0);
    expect(custom[forfeit + 1]).toBe('　　輪空比分：得分 13、失分 5');
    expect(defaults.some((line) => line.includes('輪空比分'))).toBe(false);
    expect(custom.filter((line) => !line.includes('輪空比分'))).toEqual(defaults);
  });

  it('turns the RPC JSON into a source input and a visible-only document', () => {
    const parsed = parsePublicRulesJson(json());
    expect(parsed).not.toBeNull();
    expect(parsed!.code).toBe('spring-abc123');
    expect(parsed!.published).toBe(false);
    expect(parsed!.updatedAt).toBe('2026-10-08T00:00:00Z');
    // No built-in chapters are invented: absent from the JSON means hidden.
    expect(parsed!.document.sections.map((section) => section.key)).toEqual(['purpose', 'custom:7f3a9c21']);
    expect(parsed!.document.sections.every((section) => !section.hidden)).toBe(true);
    expect(parsed!.source.tournament.units).toEqual({ host: ['A 協會'] });
    expect(parsed!.source.divisions?.[0]).toMatchObject({
      order: 2,
      targetDistance: { min: 6, max: 10 },
      teamCount: null,
    });
    expect(parsed!.source.divisions?.[0].stages.map((stage) => stage.id)).toEqual(['stage-2-2', 'stage-2-1']);
    expect(parsed!.source.divisions?.[0].stages.every((stage) => stage.divisionId === 'division-2')).toBe(true);
  });

  it('feeds the shared derive function with the right ordering', () => {
    const parsed = parsePublicRulesJson(json())!;
    const auto = deriveAutoBlocks(parsed.source);
    expect(auto.competition?.lines[0]).toBe('（一）女子組');
    // 公開組 (order 1) has no stages, so 女子組 is the first numbered entry.
    expect(auto.competition?.lines.filter((line) => line.startsWith('　第'))).toEqual([
      '　第 1 階段：預賽（分組循環）',
      '　第 2 階段：決賽（單敗淘汰）',
    ]);
    expect(auto.competition?.lines.filter((line) => line.includes('棄權比分'))).toEqual([
      '　　棄權比分：勝方 7 分、棄權方 0 分',
    ]);
    expect(auto.eligibility?.lines).toEqual(['（一）女子組：混合 3 對 3，上限 8 隊，目標球距離 6～10 公尺']);
    expect(auto.times?.lines).toEqual(['11 月 28 日（六） 08:30 開始（女子組 13:00–17:00）']);
    expect(JSON.stringify(auto)).not.toContain('h2h');
  });

  it.each([
    [undefined, '一場'],
    [1, '一場'],
    [2, '兩場（雙循環）'],
    [3, ' 3 場'],
    [4, ' 4 場'],
    ['2', '一場'],
    [2.5, '一場'],
    [5, '一場'],
  ])('derives the rule text for RPC cycleCount %s', (cycleCount, matches) => {
    const payload = json();
    const [division] = payload.divisions;
    const [final, preliminary] = division.stages;
    const config = { ...preliminary.config, groupCount: 1, ...(cycleCount === undefined ? {} : { cycleCount }) };
    const parsed = parsePublicRulesJson({
      ...payload,
      divisions: [{ ...division, stages: [final, { ...preliminary, config }] }],
    })!;
    expect(deriveAutoBlocks(parsed.source).competition?.lines).toContain(
      `　　每隊和其他隊各打${matches}，依成績排名。`,
    );
  });

  it('keeps null sections as null and treats unknown or missing values as null', () => {
    const value = { ...json(), registration: null, awardRule: null, eventDays: null, divisions: null };
    const parsed = parsePublicRulesJson(value)!;
    expect(parsed.source.registration).toBeNull();
    expect(parsed.source.awardRule).toBeNull();
    expect(parsed.source.eventDays).toBeNull();
    expect(parsed.source.divisions).toBeNull();

    const odd = parsePublicRulesJson({
      ...json(),
      registration: { url: 'javascript:alert(1)' },
      awardRule: 'x',
      eventDays: 5,
      divisions: 'x',
    })!;
    expect(odd.source.registration).toBeNull();
    expect(odd.source.awardRule).toBeNull();
    expect(odd.source.eventDays).toBeNull();
    expect(odd.source.divisions).toBeNull();
  });

  it('drops malformed chapters, stages, divisions and days instead of throwing', () => {
    const value = json();
    value.rules.sections.push(
      { key: 'purpose', title: '目的', body: 'dup' },
      { key: 'nope', title: 'x', body: '' },
      { key: 'venue', title: ' 地點', body: '' },
      { key: 'times', title: '時間', body: 5 as unknown as string },
    );
    (value.divisions[0].stages as unknown[]).push({ stageOrder: 3, name: 'bad', config: { format: 'nope' } }, null);
    (value.divisions as unknown[]).push(null, { order: 'x', name: 'y' });
    (value.divisions[0].days as unknown[]).push({ date: '2026-02-30', windows: [] });

    const parsed = parsePublicRulesJson(value)!;
    expect(parsed.document.sections.map((section) => section.key)).toEqual(['purpose', 'custom:7f3a9c21']);
    expect(parsed.source.divisions).toHaveLength(2);
    expect(parsed.source.divisions?.[0].stages).toHaveLength(2);
    expect(parsed.source.divisions?.[0].days).toHaveLength(1);
  });

  it('uses the default title for a built-in chapter sent with title null (the RPC shape)', () => {
    const value = json();
    (value.rules.sections as unknown[]).push(
      { key: 'venue', title: null, body: 'v' },
      { key: 'custom:00000001', title: null, body: 'no title' },
    );
    const parsed = parsePublicRulesJson(value)!;
    expect(parsed.document.sections.map((section) => [section.key, section.title])).toEqual([
      ['purpose', '目的'],
      ['custom:7f3a9c21', '附件：同意書'],
      ['venue', '活動地點'],
    ]);
  });

  it('drops all details of a division when one is invalid', () => {
    const value = json();
    value.divisions[0].teamCap = 1;
    const parsed = parsePublicRulesJson(value)!;
    expect(parsed.source.divisions?.[0]).toMatchObject({ teamCap: null, playFormat: null, targetDistance: null });
  });

  it('returns null for unusable JSON', () => {
    for (const bad of [null, 'x', [], {}, { tournament: {}, rules: {} }, { ...json(), rules: { sections: 'x' } }]) {
      expect(parsePublicRulesJson(bad)).toBeNull();
    }
  });
});

describe('whitelistStageConfig', () => {
  it('keeps only the public keys, including nested time keys', () => {
    const common = {
      pointsToWin: 13,
      forfeitWinScore: 7,
      forfeitLoseScore: 3,
      time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
      groupCount: 2,
      roundCount: 3,
      advanceCount: null,
      grandFinal: 'none',
    };
    const input = {
      ...common,
      time: { ...common.time, secret: 1 },
      cycleCount: 2,
      byeWinScore: 11,
      byeLoseScore: 5,
      tiebreakRule: 'h2h-diff-v1',
      pairingRule: 'x',
      groupAdvanceCounts: [1, 1],
      ['__proto__']: { evil: 1 },
    };
    const roundRobin = whitelistStageConfig({ ...input, format: 'round_robin' });
    const swiss = whitelistStageConfig({ ...input, format: 'swiss' });

    expect(roundRobin).toEqual({ ...common, format: 'round_robin', cycleCount: 2 });
    expect(swiss).toEqual({ ...common, format: 'swiss', byeWinScore: 11, byeLoseScore: 5 });
    expect([...new Set([...Object.keys(roundRobin), ...Object.keys(swiss)])].sort())
      .toEqual([...STAGE_CONFIG_PUBLIC_KEYS].sort());
  });

  it('drops values of the wrong type and non-objects', () => {
    expect(whitelistStageConfig({ format: 'nope', pointsToWin: '13', grandFinal: 'x', time: 'x' })).toEqual({});
    expect(whitelistStageConfig(null)).toEqual({});
    expect(whitelistStageConfig([])).toEqual({});
    expect(toPublicStageConfig({ format: 'swiss', pointsToWin: 13 })).toBeNull();
  });

  const config = { format: 'single_elim', pointsToWin: 13, time: { mode: 'open', bufferMinutes: 10 } };

  it('ignores cycle count outside round robin', () => {
    expect(toPublicStageConfig({ ...config, cycleCount: 2 })).not.toHaveProperty('cycleCount');
  });

  it.each([
    [{ byeLoseScore: 5 }, { byeLoseScore: 5 }],
    [{ byeWinScore: 0, byeLoseScore: 5 }, { byeLoseScore: 5 }],
    [{ byeWinScore: 5, byeLoseScore: 5 }, { byeWinScore: 5 }],
    [{ byeWinScore: 14, byeLoseScore: -1 }, {}],
    [{ byeWinScore: '5', byeLoseScore: 4.5 }, {}],
  ])('B4 only keeps legal public Swiss bye scores %j', (input, expected) => {
    const swiss = { ...config, format: 'swiss' };
    expect(whitelistStageConfig({ ...swiss, ...input })).toEqual({ ...swiss, ...expected });
    expect(whitelistStageConfig({ ...config, ...input })).toEqual(config);
  });

  it.each([1, 7, 13])('keeps a valid forfeit score of %s', (forfeitWinScore) => {
    const input = { ...config, forfeitWinScore };
    expect(whitelistStageConfig(input).forfeitWinScore).toBe(forfeitWinScore);
    expect(toPublicStageConfig(input)?.forfeitWinScore).toBe(forfeitWinScore);
  });

  it.each([undefined, '7', null, true, {}, [], 0, -1, 7.5, Infinity, NaN, 14, 2 ** 53].map(
    (forfeitWinScore) => ({ forfeitWinScore }),
  ))(
    'drops an invalid forfeit score of $forfeitWinScore',
    ({ forfeitWinScore }) => {
      const input = { ...config, forfeitWinScore };
      expect(whitelistStageConfig(input)).not.toHaveProperty('forfeitWinScore');
      expect(toPublicStageConfig(input)).not.toHaveProperty('forfeitWinScore');
    },
  );

  it('requires a numeric points target to keep a forfeit score', () => {
    expect(whitelistStageConfig({ forfeitWinScore: 7 })).toEqual({});
    expect(whitelistStageConfig({ pointsToWin: '13', forfeitWinScore: 7 })).toEqual({});
    expect(whitelistStageConfig({ pointsToWin: '13', forfeitLoseScore: 3 })).toEqual({});
  });

  it.each([0, 3, 6])('keeps a valid forfeiting score of %s', (forfeitLoseScore) => {
    const input = { ...config, forfeitWinScore: 7, forfeitLoseScore };
    expect(whitelistStageConfig(input)).toHaveProperty('forfeitLoseScore', forfeitLoseScore);
    expect(toPublicStageConfig(input)).toHaveProperty('forfeitLoseScore', forfeitLoseScore);
  });

  it.each([7, 8, -1, 2.5, '3', null, true, Infinity, NaN])('drops an invalid forfeiting score of %s', (forfeitLoseScore) => {
    const input = { ...config, forfeitWinScore: 7, forfeitLoseScore };
    expect(whitelistStageConfig(input)).not.toHaveProperty('forfeitLoseScore');
    expect(toPublicStageConfig(input)).not.toHaveProperty('forfeitLoseScore');
  });

  it('uses the target as the upper bound when a winning score is missing or invalid', () => {
    expect(toPublicStageConfig({ ...config, forfeitLoseScore: 12 })).toHaveProperty('forfeitLoseScore', 12);
    expect(toPublicStageConfig({ ...config, forfeitWinScore: '7', forfeitLoseScore: 12 })).toHaveProperty('forfeitLoseScore', 12);
    expect(toPublicStageConfig({ ...config, forfeitLoseScore: 13 })).not.toHaveProperty('forfeitLoseScore');
  });
});
