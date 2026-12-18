import { describe, expect, it } from 'vitest';

import { fixtureSwissBoard } from '../contract-fixture-swiss';
import { findChampion } from '../board';
import { FIXTURE_MATCHES, fixtureBoard, fixtureRules } from '../contract-fixture';
import { buildStageStandings } from '@/lib/stages/results';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { matchRef } from '@/lib/stages/schedule';

import { withChampionRoundCaption } from './__fixtures__/champion-round-caption';
import { compactSlotCopy } from './__fixtures__/compact-slot-copy';
import frozenFixture from './__snapshots__/v1-fixture.json';
import frozenBracket from './__snapshots__/v1-fixture-bracket.json';
import { stageProgress, toPublicTournamentV1 } from './to-v1';

describe('toPublicTournamentV1 — fixture snapshot', () => {
  it('serialises the fixture board to the frozen v1 JSON with the approved final heading', () => {
    const dto = toPublicTournamentV1({ ...fixtureBoard(), announcements: [{ id: 'announcement-fixture', body: '賽事公告\n請留意場次時間', createdAt: '2026-09-24T01:00:00.000Z' }] }, fixtureRules());

    expect(JSON.stringify(dto)).toBe(JSON.stringify(withChampionRoundCaption(frozenFixture, 'm-se:r1:m1')));
  });

  it('is deterministic for the same snapshot, whatever order the rows arrive in', () => {
    const board = fixtureBoard();
    const shuffled = {
      ...board,
      teams: [...board.teams].reverse(),
      stages: [...board.stages].reverse(),
      matches: [...board.matches].reverse(),
    };

    expect(toPublicTournamentV1(shuffled, fixtureRules())).toEqual(toPublicTournamentV1(board, fixtureRules()));
  });

  it('keeps the final stage advancement in the summary and shortens it only in chapter nine', () => {
    const dto = toPublicTournamentV1(fixtureBoard(), fixtureRules());
    const final = dto.summary[0].stages.find(({ stageId }) => stageId === 'stage-ko');
    const lines = dto.rules?.chapters.find(({ no }) => no === '九')?.autoLines;

    expect(final?.items).toContainEqual({ label: '晉級', value: '這是最後一個階段，成績即為最終名次' });
    expect(lines).toContain('　　晉級：成績即為最終名次');
    expect(lines).not.toContain('　　晉級：這是最後一個階段，成績即為最終名次');
  });
});

describe('toPublicTournamentV1 — fields that must not leave the server', () => {
  const json = JSON.stringify(toPublicTournamentV1(fixtureBoard(), fixtureRules()));

  it.each([
    'owner_id', 'ownerId', 'owner-should-not-leak',
    'schedule_revision', 'scheduleRevision',
    'published_at', 'publishedAt',
    'is_public', 'isPublic',
    'end_scores', 'endScores',
    '"config"', 'advanceCount', 'placementScope', 'pointsToWin', 'bufferMinutes',
    'adv:',
    // #14 rules: internal keys and columns stay on the server.
    'revision', 'hidden', 'owner', 'content_updated_at',
    '"key"', 'appendix', 'awardRows', 'organizerLines', 'entryFee', 'sections',
  ])('does not contain %s', (needle) => {
    expect(json).not.toContain(needle);
  });

  it('never outputs a placeholder id, even if one reaches a team column', () => {
    const board = fixtureBoard();
    board.matches = board.matches.map((match) =>
      match.stageId === 'stage-ko' ? { ...match, teamAId: 'adv:1', teamBId: 'adv:2' } : match,
    );
    const dto = toPublicTournamentV1(board);

    expect(JSON.stringify(dto)).not.toContain('adv:');
    expect(dto.matches.find((match) => match.matchKey === 'se:r1:m1')).toMatchObject({
      teamAId: null,
      teamBId: null,
    });
  });

  it('drops rows whose division is not on the published schedule', () => {
    const dto = toPublicTournamentV1(fixtureBoard());

    expect(dto.stages.map((stage) => stage.id)).toEqual(['stage-rr', 'stage-ko']);
    expect(dto.teams.map((team) => team.id)).not.toContain('team-orphan');
    expect(dto.matches.map((match) => match.id)).not.toContain('m-orphan');
    expect(JSON.stringify(dto)).not.toContain('孤兒隊');
  });
});

describe('toPublicTournamentV1 — undecided things stay undecided', () => {
  const dto = toPublicTournamentV1(fixtureBoard());

  it('leaves an undrawn opponent null and explains the slot instead', () => {
    const final = dto.matches.find((match) => match.matchKey === 'se:r1:m1');

    expect(final).toMatchObject({ teamAId: null, teamBId: null, bye: false, voided: false });
    expect(final?.slotALabel).toEqual(expect.any(String));
    expect(final?.slotBLabel).toEqual(expect.any(String));
  });

  it('keeps every final place pending while the bracket is unplayed', () => {
    const [placements] = dto.results.finalPlacements;

    expect(placements).toMatchObject({ stageId: 'stage-ko', scope: 2, complete: false });
    expect(placements.places?.every((place) => place.teamId === null) ?? true).toBe(true);
  });

  it('marks a provisional table and names no champion', () => {
    const [table] = dto.results.standings;

    expect(table.outstanding).toBe(2);
    expect(table.rows.every((row) => row.advancement === 'tbd')).toBe(true);
    expect(dto.results.champions).toEqual([{ divisionId: 'div-1', stageId: null, teamId: null }]);
  });

  it('outputs a bye as a bye, not as a played match', () => {
    const board = fixtureBoard();
    board.matches = [
      ...board.matches.filter((match) => match.stageId !== 'stage-ko'),
      {
        ...FIXTURE_MATCHES.find((match) => match.stageId === 'stage-ko')!,
        teamAId: 'team-1',
        teamBId: null,
        courtNo: null,
        scheduledAt: null,
        matchNo: null,
      },
    ];
    const bye = toPublicTournamentV1(board).matches.find((match) => match.matchKey === 'se:r1:m1');

    expect(bye).toMatchObject({ teamAId: 'team-1', teamBId: null, bye: true, scoreA: null, scoreB: null });
  });
});

describe('toPublicTournamentV1 — same answers as the public page', () => {
  it('names the champion the page names, once the final is played', () => {
    const board = fixtureBoard();
    board.matches = board.matches.map((match) => {
      if (match.matchKey === 'rr:g1:r3:m1') return { ...match, scoreA: 13, scoreB: 4, status: 'done' as const };
      if (match.matchKey === 'rr:g1:r3:m2') return { ...match, scoreA: 13, scoreB: 10, status: 'done' as const };
      if (match.stageId === 'stage-ko') {
        return { ...match, teamAId: 'team-1', teamBId: 'team-2', scoreA: 9, scoreB: 13, status: 'done' as const };
      }
      return match;
    });
    board.entries = [
      ...board.entries,
      { stageId: 'stage-ko', teamId: 'team-1', groupNo: null, seedInStage: 1 },
      { stageId: 'stage-ko', teamId: 'team-2', groupNo: null, seedInStage: 2 },
    ];
    const dto = toPublicTournamentV1(board);
    const pageChampion = findChampion({
      stages: board.stages.filter((stage) => stage.divisionId === 'div-1'),
      matches: board.matches.filter((match) => match.stageId !== 'stage-orphan'),
      teams: board.teams,
      entries: board.entries,
    });

    expect(pageChampion?.teamName).toBe('乙隊');
    expect(dto.results.champions).toEqual([{ divisionId: 'div-1', stageId: 'stage-ko', teamId: 'team-2' }]);
    expect(dto.results.finalPlacements[0]).toMatchObject({ complete: true });
    expect(dto.results.finalPlacements[0].places).toEqual([
      { place: 1, teamId: 'team-2', groupNo: null },
      { place: 2, teamId: 'team-1', groupNo: null },
    ]);
    expect(dto.results.standings[0].rows.map((row) => [row.rank, row.teamId, row.advancement])).toEqual([
      [1, 'team-1', 'advanced'],
      [2, 'team-2', 'advanced'],
      [3, 'team-3', 'out'],
      [4, 'team-4', 'out'],
    ]);
  });
});

describe('toPublicTournamentV1 — #70 stage progress', () => {
  type Board = ReturnType<typeof fixtureBoard>;
  const progressOf = (board: Board) =>
    Object.fromEntries(toPublicTournamentV1(board).stages.map((stage) => [stage.id, stage.progress]));
  const finishRoundRobin = (board: Board) => {
    board.matches = board.matches.map((match) => {
      if (match.matchKey === 'rr:g1:r3:m1') return { ...match, scoreA: 13, scoreB: 4, status: 'done' as const };
      if (match.matchKey === 'rr:g1:r3:m2') return { ...match, scoreA: 13, scoreB: 10, status: 'done' as const };
      return match;
    });
    return board;
  };

  it('reads progress from the matches, not from the stored stage status', () => {
    const dto = toPublicTournamentV1(fixtureBoard());

    expect(dto.stages.map((stage) => [stage.id, stage.status, stage.progress])).toEqual([
      ['stage-rr', 'active', 'in_progress'],
      ['stage-ko', 'draft', 'not_started'],
    ]);
  });

  it('marks a stage complete when the 排名 tab shows it as 已完成', () => {
    const board = finishRoundRobin(fixtureBoard());
    board.stages = board.stages.map((stage) => ({ ...stage, status: 'draft' as const }));
    const dto = toPublicTournamentV1(board);

    expect(dto.results.standings[0].outstanding).toBe(0);
    expect(progressOf(board)).toEqual({ 'stage-rr': 'complete', 'stage-ko': 'not_started' });
  });

  it('counts a match being played as started', () => {
    const board = fixtureBoard();
    board.matches = board.matches.map((match) =>
      match.stageId === 'stage-ko'
        ? { ...match, teamAId: 'team-1', teamBId: 'team-2', status: 'playing' as const }
        : match,
    );

    expect(progressOf(board)['stage-ko']).toBe('in_progress');
  });

  it('does not count a bye as started, nor as left to play', () => {
    const ko = FIXTURE_MATCHES.find((match) => match.stageId === 'stage-ko')!;
    const bye = { ...ko, id: 'm-bye', matchKey: 'se:r1:m2', teamAId: 'team-3', teamBId: null, courtNo: null, scheduledAt: null, matchNo: null, status: 'done' as const };
    const board = finishRoundRobin(fixtureBoard());
    board.matches = [
      ...board.matches.map((match) =>
        match.stageId === 'stage-ko' ? { ...match, teamAId: 'team-1', teamBId: 'team-2' } : match),
      bye,
    ];

    expect(progressOf(board)['stage-ko']).toBe('not_started');

    board.matches = board.matches.map((match) =>
      match.id === ko.id ? { ...match, scoreA: 13, scoreB: 9, status: 'done' as const } : match);

    expect(progressOf(board)['stage-ko']).toBe('complete');
  });

  it('leaves a stage with no matches not started', () => {
    const board = fixtureBoard();
    board.matches = board.matches.filter((match) => match.stageId !== 'stage-ko');

    expect(progressOf(board)['stage-ko']).toBe('not_started');
  });
});

describe('stageProgress', () => {
  const reservation = {
    id: 'm-swiss', stageId: 'stage-sw', matchKey: 'swiss:r2:m1', roundNo: 2, groupNo: null,
    teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: 3, courtNo: 1,
    scheduledAt: '2026-08-01T02:00:00.000Z', exactTime: false, conditional: false, status: 'pending' as const,
  };
  const played = {
    ...reservation, id: 'm-swiss-1', matchKey: 'swiss:r1:m1', roundNo: 1, matchNo: 1,
    teamAId: 'team-1', teamBId: 'team-2', scoreA: 13, scoreB: 2, status: 'done' as const,
  };

  it('keeps an unpaired Swiss reservation outstanding, but not started', () => {
    expect(stageProgress({ ...fixtureBoard().stages[0], id: 'stage-sw', format: 'swiss' }, [reservation], new Set())).toBe('not_started');
    expect(stageProgress({ ...fixtureBoard().stages[0], id: 'stage-sw', format: 'swiss' }, [played, reservation], new Set())).toBe('in_progress');
  });

  it('ignores a voided fixture', () => {
    const reset = { ...played, id: 'm-gf2', matchKey: 'de:gf:m2', teamAId: null, teamBId: null, scoreA: null, scoreB: null, status: 'pending' as const };

    expect(stageProgress(fixtureBoard().stages[1], [played, reset], new Set([matchRef(reset.stageId, reset.matchKey)]))).toBe('complete');
  });
});

describe('toPublicTournamentV1 — #14 rules and division details', () => {
  it('outputs rules: null when the rules are not public (or could not be read)', () => {
    expect(toPublicTournamentV1(fixtureBoard()).rules).toBeNull();
    expect(toPublicTournamentV1(fixtureBoard(), null).rules).toBeNull();
  });

  it('maps the rules to the plan §7.2 shape with named fields only', () => {
    const rules = toPublicTournamentV1(fixtureBoard(), fixtureRules()).rules!;

    expect(Object.keys(rules)).toEqual(['updatedAt', 'registration', 'awardRule', 'chapters']);
    expect(rules.updatedAt).toBe('2026-07-01T08:30:00+00:00');
    expect(rules.registration).toEqual({
      deadline: '2026-07-20',
      url: 'https://forms.example.com/summer-open',
      fee: '每隊 1,800 元',
      contacts: [
        { name: '陳幹事', phone: '02-2345-6789', email: 'open@example.com.tw' },
        { name: '林幹事', phone: null, email: null },
      ],
    });
    expect(rules.awardRule).toEqual([{ minTeams: 3, places: 1 }, { minTeams: 8, places: 3 }]);
    expect(rules.chapters.every((chapter) => Object.keys(chapter).join() === 'no,title,autoLines,body')).toBe(true);
    expect(rules.chapters.map((chapter) => chapter.no)).toEqual([
      '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', null,
    ]);
    expect(rules.chapters[7]).toMatchObject({ title: '報名方式', body: '逾期不受理。' });
    expect(rules.chapters.at(-1)).toMatchObject({ no: null, title: '附件：個人資料提供同意書' });
  });

  it('never carries tiebreak words or organizer-only award lines in the chapters', () => {
    const json = JSON.stringify(toPublicTournamentV1(fixtureBoard(), fixtureRules()).rules);

    expect(json).not.toMatch(/比序|本組 \d+ 隊/);
  });

  it('drops a chapter-八 link or email that would not make a safe anchor', () => {
    const rules = fixtureRules();
    rules.source.registration = {
      ...rules.source.registration!,
      url: 'javascript:alert(1)',
      contacts: [{ name: '王', phone: null, email: 'a@b.co?bcc=x@evil.com' }],
    };
    const dto = toPublicTournamentV1(fixtureBoard(), rules);

    expect(dto.rules!.registration).toMatchObject({ url: null, contacts: [{ name: '王', phone: null, email: null }] });
  });

  it('adds the division details from the published division row', () => {
    const [division] = toPublicTournamentV1(fixtureBoard()).schedule.divisions;

    expect(division).toMatchObject({
      teamCap: 16,
      playFormat: 'custom',
      playFormatCustom: '混合 3 對 3',
      targetDistance: { min: 6, max: 10 },
    });
  });

  it('outputs null details for a division row read without them', () => {
    const board = fixtureBoard();
    board.schedule = {
      ...board.schedule,
      divisions: board.schedule.divisions.map((division) => ({ ...division, details: undefined })),
    };
    const [division] = toPublicTournamentV1(board).schedule.divisions;

    expect(division).toMatchObject({ teamCap: null, playFormat: null, playFormatCustom: null, targetDistance: null });
  });

  it('never sends custom text unless the format is custom, nor half a distance', () => {
    const board = fixtureBoard();
    board.schedule = {
      ...board.schedule,
      divisions: board.schedule.divisions.map((division) => ({
        ...division,
        details: { teamCap: null, playFormat: 'triples' as const, playFormatCustom: '殘留文字', targetDistanceMin: 6, targetDistanceMax: null },
      })),
    };
    const [division] = toPublicTournamentV1(board).schedule.divisions;

    expect(division).toMatchObject({ playFormat: 'triples', playFormatCustom: null, targetDistance: null });
  });
});

describe('toPublicTournamentV1 — #67 Swiss tiebreak values', () => {
  it('exports the full table-level tiebreakers for every Swiss standings table', async () => {
    const { fixtureSwissBoard } = await import('../contract-fixture-swiss');
    const dto = toPublicTournamentV1(fixtureSwissBoard());
    expect(dto.results.standings.map(({ stageId, tiebreakers }) => [stageId, tiebreakers])).toEqual([
      ['stage-sw1', ['勝場數', '對手勝場（所有對手的勝場加總；自己輪空那輪算 0，對手的輪空勝算 1）', '得失分差（得分減失分）', '得分', '兩隊對戰成績']],
      ['stage-sw2', ['勝場數', '對手勝場去最低（去掉最弱那一輪再加總；自己輪空那輪當作對上和自己同勝場的對手，對手的輪空勝算半個）', '對手勝場（所有對手的勝場加總）', '打敗對手的勝場（只加總被你打敗的對手的勝場）', '兩隊對戰成績']],
    ]);
  });

  it('serialises the Swiss fixture to its frozen JSON', async () => {
    const { fixtureSwissBoard } = await import('../contract-fixture-swiss');
    const dto = toPublicTournamentV1(fixtureSwissBoard(), fixtureRules());
    await expect(`${JSON.stringify(dto, null, 2)}\n`).toMatchFileSnapshot('./__snapshots__/v1-fixture-swiss.json');
  });

  it('carries each picked criterion with its label; .5 under the chess template', async () => {
    const { fixtureSwissBoard } = await import('../contract-fixture-swiss');
    const dto = toPublicTournamentV1(fixtureSwissBoard(), fixtureRules());
    const [first, second] = dto.results.standings;
    expect(first.rows[0].tiebreakValues?.map((entry) => entry.criterion)).toEqual(['ow', 'pd', 'pf']);
    expect(first.rows[0].tiebreakValues?.[0]).toEqual({ criterion: 'ow', label: '對手勝場', value: 4 });
    expect(second.rows.flatMap((row) => row.tiebreakValues ?? []).some((entry) => !Number.isInteger(entry.value))).toBe(true);
    expect(second.rows[0].tiebreakValues?.map((entry) => entry.label)).toEqual(['對手勝場（去最低）', '對手勝場', '打敗對手的勝場']);
  });

  it('counts a V2 bye in published standings while preserving the raw match scores', async () => {
    const { fixtureSwissBoard } = await import('../contract-fixture-swiss');
    const board = fixtureSwissBoard();
    const legacy = toPublicTournamentV1(board, fixtureRules());
    const v2 = toPublicTournamentV1({
      ...board,
      stages: board.stages.map((stage, index) => index === 0 ? {
        ...stage,
        config: { ...stage.config, tiebreakRule: 'swiss-v2:ow.oow.pd;self=virtual;opp=full' },
      } : stage),
    }, fixtureRules());
    const firstStageRows = (snapshot: typeof v2) => snapshot.results.standings[0].rows;
    const byeTeam = (snapshot: typeof v2) => firstStageRows(snapshot).find(row => row.teamId === 'team-5');
    expect(byeTeam(legacy)).toMatchObject({ pointsFor: 25, pointsAgainst: 22, pointsDiff: 3 });
    expect(byeTeam(v2)).toMatchObject({ pointsFor: 38, pointsAgainst: 29, pointsDiff: 9 });
    expect(v2.matches.map(({ byeScore, ...match }) => {
      expect(byeScore !== undefined).toBe(match.stageId === 'stage-sw1' && match.bye);
      return match;
    })).toEqual(legacy.matches);
    expect(v2.matches.find(match => match.id === 'm-stage-sw1-swiss:r1:m3'))
      .toMatchObject({ bye: true, byeScore: { a: 13, b: 7 }, scoreA: null, scoreB: null });
  });

  it('is null for every row of the shared (round-robin) fixture', () => {
    const dto = toPublicTournamentV1(fixtureBoard(), fixtureRules());
    expect(dto.results.standings.flatMap((table) => table.rows).every((row) => row.tiebreakValues === null)).toBe(true);
  });
});

describe('toPublicTournamentV1 — bracket positions (issue 135)', () => {
  it('serialises the elimination fixture to its frozen JSON with the approved captions', async () => {
    const { fixtureBracketBoard } = await import('../contract-fixture-bracket');
    const dto = toPublicTournamentV1(fixtureBracketBoard(), fixtureRules());
    const placementLabels = new Map([
      ['m-stage-se-pl:p3-4', '季軍賽'],
      ['m-stage-gde-gde:g1:pl:p5-6', 'A 組 5–6名賽'],
      ['m-stage-gde-gde:g2:pl:p5-6', 'B 組 5–6名賽'],
    ]);
    const expected = {
      ...frozenBracket,
      // Apply the approved display copy to the expected historical wire.
      matches: frozenBracket.matches.map((match) => ({
        ...match,
        ...compactSlotCopy(match),
        label: placementLabels.get(match.id) ?? match.label,
        bracket: match.bracket?.region === 'placement' ? { ...match.bracket, roundLabel: '名次賽' } : match.bracket,
      })),
    };
    expect(JSON.stringify(dto)).toBe(JSON.stringify(withChampionRoundCaption(expected, 'm-stage-se-se:r2:m1')));
  });

  it('places every elimination match and names its round as the page does', async () => {
    const { fixtureBracketBoard } = await import('../contract-fixture-bracket');
    const dto = toPublicTournamentV1(fixtureBracketBoard());
    const at = (stageId: string, matchKey: string) =>
      dto.matches.find((match) => match.stageId === stageId && match.matchKey === matchKey)?.bracket;

    expect(dto.matches.every((match) => match.bracket != null)).toBe(true);
    // Single elimination: rounds by teams left, then the final; placement matches are 名次賽.
    expect(at('stage-se', 'se:r1:m2')).toEqual({ region: 'winners', round: 1, index: 2, group: null, roundLabel: '4 強', onLeaderPath: false });
    expect(at('stage-se', 'se:r2:m1')).toMatchObject({ region: 'winners', round: 2, index: 1, roundLabel: '冠軍賽' });
    expect(at('stage-se', 'pl:p3-4')).toMatchObject({ region: 'placement', round: 1, index: 1, group: null, roundLabel: '名次賽' });
    // Double elimination.
    expect(at('stage-de', 'de:wb:r1:m1')).toMatchObject({ region: 'winners', round: 1, roundLabel: '第 1 輪' });
    expect(at('stage-de', 'de:lb:r2:m1')).toMatchObject({ region: 'losers', round: 2, roundLabel: '敗部 · 第 2 輪' });
    expect(at('stage-de', 'de:gf:1')).toMatchObject({ region: 'grand_final', round: 1, index: 1, roundLabel: '冠軍賽' });
    expect(at('stage-de', 'de:gf:2')).toMatchObject({ region: 'grand_final', round: 2, index: 1, roundLabel: '冠軍賽 第 2 場' });
    // Group double elimination carries its group.
    expect(at('stage-gde', 'gde:g2:wb:r1:m1')).toMatchObject({ region: 'winners', round: 1, index: 1, group: 2, roundLabel: '勝部 · 第 1 輪' });
    expect(at('stage-gde', 'gde:g1:lb:r1:m1')).toMatchObject({ region: 'losers', group: 1, roundLabel: '敗部 · 第 1 輪' });
    expect(dto.matches.filter((match) => match.stageId === 'stage-gde' && match.bracket?.region === 'placement'))
      .not.toHaveLength(0);
    expect(dto.matches.filter((match) => match.bracket?.region === 'placement' && match.stageId === 'stage-gde')
      .every((match) => match.bracket?.roundLabel === '名次賽' && match.bracket.group !== null)).toBe(true);
  });

  it('marks the crimson route of each draw', async () => {
    const { fixtureBracketBoard } = await import('../contract-fixture-bracket');
    const dto = toPublicTournamentV1(fixtureBracketBoard());
    const onPath = dto.matches.filter((match) => match.bracket?.onLeaderPath).map((match) => `${match.stageId} ${match.matchKey}`);

    // The one played match in each division (the grouped draw's first is a bye); group 2 has no result yet.
    expect(onPath).toEqual(['stage-se se:r1:m1', 'stage-de de:wb:r1:m1', 'stage-gde gde:g1:wb:r1:m2']);
  });

  it('is null for round robin and Swiss matches', async () => {
    const { fixtureSwissBoard } = await import('../contract-fixture-swiss');
    const rr = toPublicTournamentV1(fixtureBoard());
    expect(rr.matches.filter((match) => match.stageId === 'stage-rr').every((match) => match.bracket === null)).toBe(true);
    expect(rr.matches.find((match) => match.matchKey === 'se:r1:m1')?.bracket).toMatchObject({ roundLabel: '冠軍賽' });
    expect(toPublicTournamentV1(fixtureSwissBoard()).matches.every((match) => match.bracket === null)).toBe(true);
  });
});

describe('toPublicTournamentV1 — advancementAdjustments', () => {
  const removal = {
    stageId: 'stage-rr',
    teamId: 'team-3',
    kind: 'disqualified' as const,
    replacementTeamId: 'team-4',
    // Fields a public record must never pass on.
    reason: '不應出現',
    actor: 'owner-should-not-leak',
    createdAt: '2026-08-01T05:00:00.000Z',
  };

  it('is an empty array when nobody was removed', () => {
    expect(toPublicTournamentV1(fixtureBoard()).advancementAdjustments).toEqual([]);
  });

  it('lists the removal with exactly four keys: no reason, operator or time', () => {
    const dto = toPublicTournamentV1({ ...fixtureBoard(), advancementOverrides: [removal] });

    expect(dto.advancementAdjustments).toEqual([
      { stageId: 'stage-rr', teamId: 'team-3', kind: 'disqualified', replacementTeamId: 'team-4' },
    ]);
    expect(Object.keys(dto.advancementAdjustments![0]!).sort()).toEqual(
      ['kind', 'replacementTeamId', 'stageId', 'teamId'],
    );
    expect(JSON.stringify(dto)).not.toMatch(/不應出現|owner-should-not-leak|2026-08-01T05:00/);
  });

  it('sorts by stage then team, whatever order the records arrive in', () => {
    const records = [
      { ...removal, stageId: 'stage-ko', teamId: 'team-2', kind: 'withdrawn' as const },
      removal,
      { ...removal, teamId: 'team-1' },
    ];
    const forward = toPublicTournamentV1({ ...fixtureBoard(), advancementOverrides: records });
    const backward = toPublicTournamentV1({ ...fixtureBoard(), advancementOverrides: [...records].reverse() });

    expect(forward.advancementAdjustments!.map((entry) => `${entry.stageId}/${entry.teamId}`)).toEqual([
      'stage-ko/team-2',
      'stage-rr/team-1',
      'stage-rr/team-3',
    ]);
    expect(backward.advancementAdjustments).toEqual(forward.advancementAdjustments);
  });

  it('marks the removed team out even when the next stage has no entries yet', () => {
    const before = toPublicTournamentV1(fixtureBoard()).results.standings.find((table) => table.stageId === 'stage-rr')!;
    const after = toPublicTournamentV1({ ...fixtureBoard(), advancementOverrides: [removal] })
      .results.standings.find((table) => table.stageId === 'stage-rr')!;
    const state = (table: typeof before, teamId: string) => table.rows.find((row) => row.teamId === teamId)!.advancement;

    expect(state(after, 'team-3')).toBe('out');
    for (const teamId of ['team-1', 'team-2', 'team-4']) expect(state(after, teamId)).toBe(state(before, teamId));
  });

  it('keeps a replacement already entered in the next stage advanced', () => {
    const board = fixtureBoard();
    const dto = toPublicTournamentV1({
      ...board,
      entries: [...board.entries, { stageId: 'stage-ko', teamId: 'team-4', groupNo: null, seedInStage: 1 }],
      advancementOverrides: [removal],
    });
    const rows = dto.results.standings.find((table) => table.stageId === 'stage-rr')!.rows;

    expect(rows.find((row) => row.teamId === 'team-3')!.advancement).toBe('out');
    expect(rows.find((row) => row.teamId === 'team-4')!.advancement).toBe('advanced');
  });
});

describe('toPublicTournamentV1 — overallPlacements: 取消資格 and 頒獎名額 (additive)', () => {
  /**
   * `div-1` as one finished round robin asking for bands: team-1 beats everyone,
   * then team-2, team-3, team-4 — places 1, 2, 3, 4.
   */
  function bandsBoard() {
    const board = fixtureBoard();
    const finish = (matchKey: string, scoreA: number, scoreB: number) => (match: (typeof board.matches)[number]) =>
      match.stageId === 'stage-rr' && match.matchKey === matchKey
        ? { ...match, scoreA, scoreB, status: 'done' as const }
        : match;
    const [rr] = board.stages.filter((stage) => stage.id === 'stage-rr');
    return {
      ...board,
      stages: [{ ...rr!, config: { ...rr!.config, advanceCount: null, finalRankingRule: 'bands-v1' as const } }],
      matches: board.matches.map(finish('rr:g1:r3:m1', 13, 9)).map(finish('rr:g1:r3:m2', 13, 6)),
    };
  }
  const dq = (teamId: string) => ({
    stageId: 'stage-rr',
    teamId,
    kind: 'disqualified' as const,
    replacementTeamId: 'team-4',
    createdAt: '2026-08-01T05:00:00.000Z',
  });

  it('has exactly these keys, with nothing but team ids for the disqualified', () => {
    const board = bandsBoard();
    const dto = toPublicTournamentV1({
      ...board,
      advancementOverrides: [{ ...dq('team-3'), reason: '不應出現' } as ReturnType<typeof dq>],
      awardSettings: [{ divisionId: 'div-1', awardPlaces: 2 }],
    });
    const overall = dto.results.overallPlacements[0]!;

    expect(Object.keys(overall).sort()).toEqual(['awardPlaces', 'complete', 'confirmation', 'disqualified', 'divisionId', 'hasPendingTieResolution', 'places', 'rule']);
    expect(overall.awardPlaces).toBe(2);
    expect(overall.disqualified).toEqual(['team-3']);
    // Without the record team-3 is third; with it team-4 moves up and team-3 has no place.
    expect(toPublicTournamentV1(board).results.overallPlacements[0]!.places.map((place) => [place.teamId, place.place]))
      .toEqual([['team-1', 1], ['team-2', 2], ['team-3', 3], ['team-4', 4]]);
    expect(overall.places.map((place) => [place.teamId, place.place]))
      .toEqual([['team-1', 1], ['team-2', 2], ['team-4', 3]]);
    expect(JSON.stringify(dto)).not.toMatch(/不應出現|2026-08-01T05:00/);
  });

  it('is empty / null when nothing is disqualified and no award places are set', () => {
    const overall = toPublicTournamentV1(bandsBoard()).results.overallPlacements[0]!;

    expect(overall.awardPlaces).toBeNull();
    expect(overall.disqualified).toEqual([]);
  });

  it('leaves 棄賽 on its place, and ignores other divisions\' settings and unknown team ids', () => {
    const board = bandsBoard();
    const plain = toPublicTournamentV1(board).results.overallPlacements[0]!;
    const dto = toPublicTournamentV1({
      ...board,
      advancementOverrides: [{ ...dq('team-3'), kind: 'withdrawn' as const }, dq('team-from-another-division')],
      awardSettings: [{ divisionId: 'div-other', awardPlaces: 3 }],
    });
    const overall = dto.results.overallPlacements[0]!;

    expect(overall.places).toEqual(plain.places);
    expect(overall.disqualified).toEqual([]);
    expect(overall.awardPlaces).toBeNull();
  });
});

describe('toPublicTournamentV1 — Swiss rounds advancement', () => {
  it.each([
    { rounds: 1, provisional: true, out: 0 },
    { rounds: 3, provisional: false, out: 3 },
  ])('keeps four-team three-round Swiss advancement correct after $rounds played rounds', ({ rounds, provisional, out }) => {
    const board = fixtureBoard();
    const stage: StageRecord = {
      ...board.stages.find((entry) => entry.id === 'stage-rr')!,
      format: 'swiss',
      config: {
        format: 'swiss', pointsToWin: 13,
        time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
        roundCount: 3, advanceCount: 1,
      },
    };
    const matches: MatchRecord[] = [
      ['team-1', 'team-2'], ['team-3', 'team-4'],
      ['team-1', 'team-3'], ['team-2', 'team-4'],
      ['team-1', 'team-4'], ['team-2', 'team-3'],
    ].slice(0, rounds * 2).map(([teamAId, teamBId], i) => ({
      id: `sw-${i}`, stageId: stage.id,
      matchKey: `swiss:r${Math.floor(i / 2) + 1}:m${i % 2 + 1}`,
      roundNo: Math.floor(i / 2) + 1, groupNo: null, teamAId, teamBId,
      scoreA: 13, scoreB: i + 1, status: 'done',
      matchNo: i + 1, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false,
    }));
    board.stages = board.stages.map((entry) => entry.id === stage.id ? stage : entry);
    board.matches = matches;
    board.entries = board.entries.filter((entry) => entry.stageId === stage.id)
      .map((entry) => ({ ...entry, groupNo: null }));
    const built = buildStageStandings({ manualRankings: [], stage, matches, teams: board.teams, entries: board.entries });
    expect(built.provisional).toBe(provisional);
    expect([...built.tables[0].advancement.values()]).toContain('out');
    const [table] = toPublicTournamentV1(board).results.standings;
    expect(table.outstanding).toBe(0);
    expect(table.rows).toHaveLength(4);
    expect(table.rows.filter((row) => row.advancement === 'out')).toHaveLength(out);
    expect(table.rows.filter((row) => row.advancement === 'tbd')).toHaveLength(4 - out);
  });
});

describe('toPublicTournamentV1 — RR group advancement', () => {
  it.each([false, true])('waits for all RR groups before inferring out (complete: %s)', (complete) => {
    const board = fixtureBoard();
    const stage: StageRecord = {
      ...board.stages.find((entry) => entry.id === 'stage-rr')!,
      config: { ...board.stages.find((entry) => entry.id === 'stage-rr')!.config, groupCount: 2, advanceCount: 2 },
    };
    const template = board.matches.find((match) => match.stageId === stage.id)!;
    board.stages = board.stages.map((entry) => entry.id === stage.id ? stage : entry);
    board.entries = ['team-1', 'team-2', 'team-3', 'team-4'].map((teamId, i) => ({
      stageId: stage.id, teamId, groupNo: Math.floor(i / 2) + 1, seedInStage: i + 1,
    }));
    board.matches = [1, 2].map((groupNo) => ({
      ...template, id: `rr-${groupNo}`, matchKey: `rr:g${groupNo}:r1:m1`, roundNo: 1, groupNo,
      teamAId: `team-${groupNo * 2 - 1}`, teamBId: `team-${groupNo * 2}`,
      scoreA: groupNo === 1 || complete ? 13 : null,
      scoreB: groupNo === 1 || complete ? 1 : null,
      status: groupNo === 1 || complete ? 'done' : 'pending',
    }));
    const built = buildStageStandings({ manualRankings: [], stage, matches: board.matches, teams: board.teams, entries: board.entries });
    expect(built.provisional).toBe(!complete);
    expect(built.tables[0].outstanding).toBe(0);
    expect(built.tables[0].advancement.get('team-2')).toBe('out');
    const [table] = toPublicTournamentV1(board).results.standings;
    expect(table.outstanding).toBe(0);
    expect(table.rows.find((row) => row.teamId === 'team-2')!.advancement).toBe(complete ? 'out' : 'tbd');
  });
});


describe('Swiss progress without reserved rows', () => {
  function row(overrides: Partial<MatchRecord> & { matchKey: string }): MatchRecord {
    return {
      id: overrides.matchKey,
      stageId: 'stage-s',
      roundNo: Number(/r(\d+)/.exec(overrides.matchKey)?.[1] ?? 1),
      groupNo: null,
      teamAId: null,
      teamBId: null,
      scoreA: null,
      scoreB: null,
      matchNo: null,
      courtNo: 1,
      scheduledAt: '2026-10-11T09:00:00+08:00',
      exactTime: true,
      conditional: false,
      status: 'pending',
      ...overrides,
    };
  }
  const done = (key: string, a: string, sa: number, sb: number, b: string) =>
    row({ matchKey: key, teamAId: a, teamBId: b, scoreA: sa, scoreB: sb, status: 'done' });
  const bye = (key: string, a: string) => row({ matchKey: key, teamAId: a, courtNo: null, scheduledAt: null });

  function swissStage(): StageRecord {
    return {
      id: 'stage-s',
      stageOrder: 1,
      name: '瑞士制',
      format: 'swiss',
      config: {
        format: 'swiss',
        pointsToWin: 13,
        time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
        roundCount: 3,
        advanceCount: null,
      },
      divisionId: 'div-1',
      status: 'active',
    };
  }

  const FIVE = ['甲', '乙', '丙', '丁', '戊'].map((name, i) => ({ id: `t${i + 1}`, name: `${name}隊`, org: null, seed: i + 1 }));
  const ROUND_1 = [done('swiss:r1:m1', 't1', 13, 5, 't2'), done('swiss:r1:m2', 't3', 13, 7, 't4'), bye('swiss:r1:m3', 't5')];
  const ROUND_2 = [done('swiss:r2:m1', 't1', 13, 10, 't3'), done('swiss:r2:m2', 't5', 13, 9, 't2'), bye('swiss:r2:m3', 't4')];
  const ROUND_3 = [done('swiss:r3:m1', 't1', 13, 6, 't4'), done('swiss:r3:m2', 't3', 13, 12, 't5'), bye('swiss:r3:m3', 't2')];
  const ALL = [...ROUND_1, ...ROUND_2, ...ROUND_3];


  it('keeps two completed rounds in progress until the configured third round is finished', () => {
    const board = fixtureBoard();
    board.stages = [{ ...swissStage(), divisionId: board.stages[0].divisionId }];
    board.teams = FIVE.map((team, index) => ({ ...board.teams[0], ...team, teamNo: index + 1 }));
    board.matches = [...ROUND_1, ...ROUND_2];
    const partial = toPublicTournamentV1(board);
    expect(partial.stages[0].progress).toBe('in_progress');
    expect(partial.results.standings[0]).toMatchObject({ outstanding: 0, provisional: true });
    board.matches = ALL;
    const complete = toPublicTournamentV1(board);
    expect(complete.stages[0].progress).toBe('complete');
    expect(complete.results.standings[0]).toMatchObject({ outstanding: 0, provisional: false });
  });
});


describe('toPublicTournamentV1 — provisional standings', () => {
  it.each([false, true])('reports round-robin provisional status when complete=%s', (complete) => {
    const board = fixtureBoard();
    if (complete) {
      board.matches = board.matches.map((match) => match.stageId === 'stage-rr'
        ? { ...match, scoreA: 13, scoreB: 5, status: 'done' as const }
        : match);
    }

    expect(toPublicTournamentV1(board).results.standings[0]).toMatchObject({
      outstanding: complete ? 0 : 2,
      provisional: !complete,
    });
  });

  it('keeps a finished group final while another group is still provisional', () => {
    const board = fixtureBoard();
    board.stages = [{ ...board.stages[0], config: { ...board.stages[0].config, groupCount: 2 } }];
    board.entries = board.entries.map((entry) => ({
      ...entry,
      groupNo: ['team-1', 'team-2'].includes(entry.teamId) ? 1 : 2,
    }));
    board.matches = [
      { ...FIXTURE_MATCHES[0], id: 'group-1', matchKey: 'rr:g1:r1:m1', groupNo: 1,
        teamAId: 'team-1', teamBId: 'team-2', scoreA: 13, scoreB: 5, status: 'done' },
      { ...FIXTURE_MATCHES[0], id: 'group-2', matchKey: 'rr:g2:r1:m1', groupNo: 2,
        teamAId: 'team-3', teamBId: 'team-4', scoreA: null, scoreB: null, status: 'pending' },
    ];

    expect(toPublicTournamentV1(board).results.standings.map(({ groupNo, outstanding, provisional }) =>
      ({ groupNo, outstanding, provisional }))).toEqual([
      { groupNo: 1, outstanding: 0, provisional: false },
      { groupNo: 2, outstanding: 1, provisional: true },
    ]);
  });
});

describe('Swiss V2 bye scores in the public contract', () => {
  it('only adds a score for a real Swiss V2 bye', () => {
    const fixture = structuredClone(fixtureSwissBoard());
    const [stage, other] = fixture.stages;
    const [match, playable, bye] = fixture.matches;
    const rule = 'swiss-v2:ow.oow.pd;self=virtual;opp=full';
    stage.config.tiebreakRule = rule;
    delete other.config.tiebreakRule;
    const noSide = { ...bye, id: 'no-side', matchKey: 'swiss:r1:m4', teamAId: null };
    const awaiting = { ...bye, id: 'awaiting', matchKey: 'swiss:r1:m5', courtNo: 1 };
    const unscheduled = { ...playable, courtNo: null, scheduledAt: null };
    const invalid = { ...stage, config: { ...stage.config, tiebreakRule: 'swiss-v2:ow.ow;self=zero;opp=full' } } as StageRecord;
    const nonSwiss: StageRecord = { ...stage, format: 'single_elim', config: { ...stage.config, format: 'single_elim' } };
    const dto = (head: StageRecord) => toPublicTournamentV1({
      ...fixture, stages: [head, other], matches: [match, unscheduled, bye, noSide, awaiting, ...fixture.matches.filter((m) => m.stageId === other.id)],
    });
    expect(dto(stage).matches.filter((row) => row.byeScore !== undefined).map((row) => row.id)).toEqual([bye.id]);
    expect(dto(invalid).matches.every((row) => row.byeScore === undefined)).toBe(true);
    expect(dto(nonSwiss).matches.every((row) => row.byeScore === undefined)).toBe(true);
  });

  it.each([[13, 7], [11, 6], [1, 1], [2, 2]])('adds %s:%s on the stored sides without changing any existing match field', (target, against) => {
    const fixture = fixtureSwissBoard();
    const [stage, other] = fixture.stages;
    const matches = fixture.matches.map((match) => match.id === 'm-stage-sw1-swiss:r2:m3'
      ? { ...match, teamBId: match.teamAId, teamAId: null }
      : match);
    const board = { ...fixture, matches, stages: [{ ...stage, config: { ...stage.config, pointsToWin: target } }, other] };
    const before = toPublicTournamentV1(board);
    board.stages[0].config.tiebreakRule = 'swiss-v2:ow.oow.pd;self=zero;opp=full';
    const after = toPublicTournamentV1(board);
    const expected = before.matches.map((match) => {
      if (match.id === 'm-stage-sw1-swiss:r2:m3') return { ...match, byeScore: { a: against, b: target } };
      if (match.stageId === stage.id && match.bye) return { ...match, byeScore: { a: target, b: against } };
      return match;
    });
    expect(after.matches).toEqual(expected);
    expect(matches.find((match) => match.id === 'm-stage-sw1-swiss:r2:m3')).toMatchObject({
      teamAId: null, scoreA: null, scoreB: null, status: 'pending',
    });
  });
});
