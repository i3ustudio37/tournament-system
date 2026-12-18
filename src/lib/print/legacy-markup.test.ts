import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { buildStageSections } from '@/app/(app)/t/[id]/bracket/model';
import { BracketInspectionPrint, ScheduleInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { legacyBaselineFixture } from '@/app/style-check/print/legacy-baseline/fixture';
import { swissPrintFixture } from '@/app/style-check/print/swiss/fixture';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';
import { formatScheduledTime } from '@/lib/stages/schedule';

it('preserves the legacy inspection markup for a single stage of each format and the schedule', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-07T02:03:00Z'));

  try {
    const samples = ['single-elim', 'double-elim', 'round-robin', 'swiss', 'schedule'] as const;
    const digests = Object.fromEntries(samples.map(sample => {
      const { division, schedule, stages, matches, teams, eventName } = legacyBaselineFixture(sample);
      const teamNames = new Map(teams.map(team => [team.id, team.name]));
      const query = parseScheduleView({ view: 'table' }, schedule.divisions, schedule.days, stages);
      const html = renderToStaticMarkup(sample === 'schedule'
        ? createElement(ScheduleInspectionPrint, {
          schedule, eventName, venue: null, query,
          data: buildScheduleInspection({ stages, matches, resources: schedule, teamNames }, query.selection),
        })
        : createElement(BracketInspectionPrint, {
          sections: buildStageSections({ stages, matches, teamNames, teamOrder: teams.map(team => team.id) }),
          matches, teams, tournamentName: eventName, divisionName: division.name, venue: null,
          eventDates: schedule.days.map(day => day.date),
        }));
      // CSS Modules hashes the bracket wrapper differently after the stylesheet moves.
      let normalized = html.replace(/^<div class="[^"]*bracketPrint[^"]*"/, '<div class="bracketPrint"');
      if (sample === 'double-elim') {
        expect(normalized).toMatch(/#\d+勝隊/);
        expect(normalized).toMatch(/#\d+敗隊/);
        normalized = normalized.replace(/#(\d+)([勝敗])隊/g, '場次 $1 $2隊');
      }
      if (sample !== 'double-elim') {
        // Check the new PrintDocument dimensions before hashing these migrated formats with the original geometry.
        const [paperWidth, paperHeight, canvasWidth, sheetHeight, canvasHeight, oldHeight, oldCanvasHeight] =
          sample === 'single-elim' ? [297, 210, 1123, 192, 726, 209, 794] : [210, 297, 794, 280, 1058, 296, 1123];
        const sheetSize = (height: number, canvas: number) =>
          `--print-paper-height:${height}mm;--print-canvas-width:${canvasWidth}px;--print-canvas-height:${canvas}px`;
        const pageSize = (height: number) => `size: ${paperWidth}mm ${height}mm;`;
        expect(normalized).toContain(sheetSize(sheetHeight, canvasHeight));
        expect(normalized).toContain(pageSize(paperHeight));
        normalized = normalized.replaceAll(sheetSize(sheetHeight, canvasHeight), sheetSize(oldHeight, oldCanvasHeight))
          .replaceAll(pageSize(paperHeight), pageSize(oldHeight));
        if (sample === 'round-robin') {
          const rowHeight = (height: number) => `style="height:${height}px"`;
          expect(normalized).toContain(rowHeight(55));
          normalized = normalized.replaceAll(rowHeight(55), rowHeight(60));
        }
      }
      if (process.env.STM_PRINT_BASELINE_OUTPUT) {
        writeFileSync(`${process.env.STM_PRINT_BASELINE_OUTPUT}-${sample}.html`, normalized);
      }
      return [sample, createHash('sha256').update(normalized).digest('hex')];
    }));
    // The round-robin snapshot includes the fixed-width colgroup added in 615f03ff.
    // The single-elimination snapshot includes the 場地 N metadata and the 冠軍賽 heading.
    // 項目 225：瑞士輪欄寬、戰績列對齊、時間兩行與時段粗線。
    expect(digests).toMatchInlineSnapshot(`
      {
        "double-elim": "6005c6dc67280ba89b7c213ed00aff796f2db6dc022f4edf04b78be6a67668d7",
        "round-robin": "73020ce2d8343a26b63ab12abe3f755f1bf548756d093309abf8231a25435286",
        "schedule": "870941c6c95052a70e4a9bf25831d9fd12607b732ce9d14487fc2ab04f0fbcb8",
        "single-elim": "0c0978ce4accaf03248382b8b4e663be7e1a8bfb5be45f91150d7d6f35ea0083",
        "swiss": "e8e90686534238d92f02b08e50159dd5c200bd669ca12f9ab334c1ca9c2a12e5",
      }
    `);
  } finally {
    vi.useRealTimers();
  }
});

it('prints all Swiss pairings with prematch record groups and marks crossing in team B', () => {
  const { stages, matches, teams, tournamentName, division, venue, eventDates } = swissPrintFixture();
  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  const sections = buildStageSections({ stages, matches, teamNames, teamOrder: teams.map(team => team.id) });
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, {
    sections, matches, teams, tournamentName, divisionName: division.name, venue, eventDates,
  }));
  expect(html.match(/data-print-page=""/g)).toHaveLength(3);
  expect(html.match(/data-swiss-match="/g)).toHaveLength(60);
  for (const match of matches) {
    expect(html.split(`data-swiss-match="${match.id}"`)).toHaveLength(2);
  }
  expect(html).toContain('0 勝 0 敗');
  expect(html).toContain('2 勝 0 敗');
  expect(html).toContain('40 隊 · 3 輪');
  expect(html).toContain('北海岸跨校社區全民體…');
  const crossingRows = html.match(/<tr[^>]*>(?:(?!<\/tr>).)*跨組.*?<\/tr>/g);
  expect(crossingRows).toHaveLength(2);
  for (const row of crossingRows ?? []) expect(row.split('</td>').at(-3)).toContain('跨組');
  expect(html).not.toContain('WIN');
});

it('uses numeric match numbers for simultaneous Swiss matches, preserves ties, and puts unscheduled matches last', () => {
  const fixture = swissPrintFixture();
  const slots = [
    { matchNo: 10, scheduledAt: '2026-12-07T02:30:00Z' },
    { matchNo: null, scheduledAt: null },
    { matchNo: 2, scheduledAt: '2026-12-07T10:30:00+08:00' },
    { matchNo: null, scheduledAt: null },
    { matchNo: 2, scheduledAt: '2026-12-07T02:30:00Z' },
    { matchNo: 1, scheduledAt: null },
  ];
  const matches = fixture.matches.slice(0, slots.length)
    .map((match, index) => ({ ...match, ...slots[index] }));
  const teamNames = new Map(fixture.teams.map(team => [team.id, team.name]));
  const sections = buildStageSections({
    stages: fixture.stages, matches, teamNames, teamOrder: fixture.teams.map(team => team.id),
  });
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, {
    sections, matches, teams: fixture.teams, tournamentName: fixture.tournamentName,
    divisionName: fixture.division.name, venue: fixture.venue, eventDates: fixture.eventDates,
  }));

  expect([...html.matchAll(/data-swiss-match="([^"]+)"[^>]*><td[^>]*>(#\d+)?<\/td>/g)]
    .map(([, id, number]) => [id, number])).toEqual([
    [matches[2].id, '#2'],
    [matches[4].id, '#2'],
    [matches[0].id, '#10'],
    [matches[5].id, '#1'],
    [matches[1].id, undefined],
    [matches[3].id, undefined],
  ]);
});

it('prints the time belonging to each Swiss match ID even when its slot and printed order differ', () => {
  const fixture = swissPrintFixture();
  const secondRound = fixture.matches.filter(match => match.roundNo === 2);
  const first = { ...secondRound[0], matchNo: 21, scheduledAt: '2026-12-06T04:50:00Z', exactTime: true };
  const second = { ...secondRound[1], matchNo: 22, scheduledAt: '2026-12-06T12:20:00+08:00', exactTime: false };
  const unscheduled = { ...secondRound[2], scheduledAt: null, courtNo: null };
  const bye = { ...secondRound[3], teamBId: null, matchNo: null, scheduledAt: null, courtNo: null };
  const replacements = new Map([first, second, unscheduled, bye].map(match => [match.id, match]));
  const matches = fixture.matches.map(match => replacements.get(match.id) ?? match);
  const teamNames = new Map(fixture.teams.map(team => [team.id, '北海岸跨校社區全民體育交流代表隊']));
  const sections = buildStageSections({
    stages: fixture.stages, matches, teamNames, teamOrder: fixture.teams.map(team => team.id),
  });
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, {
    sections, matches, teams: fixture.teams, tournamentName: fixture.tournamentName,
    divisionName: fixture.division.name, venue: fixture.venue, eventDates: fixture.eventDates,
  }));

  expect(html.match(/data-print-page=""/g)).toHaveLength(4);
  expect(/>場次<\/th><th[^>]*>時間<\/th><th[^>]*>場地<\/th>/.test(html)).toBe(true);
  const rows = new Map([...html.matchAll(/data-swiss-match="([^"]+)"[^>]*>(.*?)<\/tr>/g)]
    .map(([, id, cells]) => [id, [...cells.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(([, cell]) => cell)]));
  for (const match of [first, second, unscheduled, bye]) expect(rows.get(match.id)).toHaveLength(6);
  expect(rows.get(first.id)?.slice(0, 2)).toEqual(['#21', formatScheduledTime(first)]);
  expect(rows.get(second.id)?.[0]).toBe('#22');
  expect(rows.get(second.id)?.[1]).toMatch(/^<span[^>]*>約<\/span><span[^>]*>12:20<\/span>$/);
  expect(rows.get(second.id)?.[3]).toContain('北海岸跨校社區全民體…');
  expect(rows.get(unscheduled.id)?.[1]).toMatch(/^<span[^>]*>時間<\/span><span[^>]*>未定<\/span>$/);
  expect(rows.get(bye.id)?.[1]).toBe('—');
});

it('fits an isolated estimate and an unscheduled match in compact time cells without marking a new slot', () => {
  const fixture = swissPrintFixture();
  const stage = { ...fixture.stages[0], config: { ...fixture.stages[0].config, roundCount: 1 } };
  const [estimated, unscheduled, bye] = fixture.matches.slice(0, 3)
    .map(match => ({ ...match, status: 'pending' as const, scoreA: null, scoreB: null, exactTime: false }));
  const matches = [
    { ...estimated, scheduledAt: '2026-12-13T15:00:00+08:00' },
    { ...unscheduled, scheduledAt: null, courtNo: null },
    { ...bye, teamBId: null, matchNo: null, scheduledAt: null, courtNo: null },
  ];
  const sections = buildStageSections({ stages: [stage], matches, teamNames: new Map(), teamOrder: [] });
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, {
    sections, matches, teams: fixture.teams, tournamentName: fixture.tournamentName,
    divisionName: fixture.division.name, venue: fixture.venue, eventDates: fixture.eventDates,
  }));
  const timeCells = [...html.matchAll(/data-swiss-match="[^"]+"[^>]*><td[^>]*>.*?<\/td>(<td[^>]*>.*?<\/td>)/g)]
    .map(([, time]) => time);
  expect(timeCells).toHaveLength(3);
  expect(timeCells[0]).toMatch(/data-compact=""[^>]*><span[^>]*>約<\/span><span[^>]*>15:00<\/span>/);
  expect(timeCells[1]).toMatch(/data-compact=""[^>]*><span[^>]*>時間<\/span><span[^>]*>未定<\/span>/);
  expect(timeCells[2]).toMatch(/>—<\/td>$/);
  expect(timeCells.every(cell => !cell.includes('rowSpan'))).toBe(true);
  expect(separatorRows(html)).toHaveLength(0);
});

function swissPhotoFixture({ extreme = false } = {}) {
  const fixture = swissPrintFixture();
  const teams = fixture.teams.filter(team => team.divisionId === fixture.division.id).slice(0, 28)
    .map((team, index) => ({
      ...team,
      name: index === 7 ? '北海岸跨校社區全民體育交流代表隊' : `合成隊 ${String(index + 1).padStart(2, '0')}`,
    }));
  const first = fixture.matches[0];
  const day = '2026-12-13';
  const match = (roundNo: number, matchNo: number, a: number, b: number, courtNo: number, clock: string) => ({
    ...first, id: `photo-${matchNo}`, matchKey: `swiss:r${roundNo}:m${matchNo}`, roundNo, matchNo, courtNo,
    teamAId: teams[a - 1].id, teamBId: teams[b - 1].id,
    scheduledAt: `${day}T${clock}:00+08:00`, exactTime: roundNo < 3,
    status: roundNo < 3 ? 'done' as const : 'pending' as const,
    scoreA: roundNo < 3 ? 13 : null, scoreB: roundNo < 3 ? 7 : null,
  });
  const history = Array.from({ length: 7 }, (_, i) => [
    match(1, i + 1, i + 1, i + 8, i + 1, '09:00'),
    match(1, i + 8, i + 15, i + 22, i + 1, '09:50'),
    match(2, i + 15, i + 1, i + 15, i + 1, '10:40'),
    match(2, i + 22, i + 8, i + 22, i + 1, '11:30'),
  ]).flat();
  const numbers = [109, 110, 111, 112, 113, 114, 115, 118, 119, 120, 121, 116, 122, 123];
  const courts = [1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 7, 5, 6];
  const finalRound = numbers.map((number, i) => {
    const pairing = match(3, number, i * 2 + 1, i * 2 + 2, courts[i], i < 7 ? '13:00' : '13:50');
    return extreme && number === 112
      ? { ...pairing, matchNo: 2_147_483_647, courtNo: 128, status: 'done' as const, scoreA: 12, scoreB: 13 }
      : pairing;
  });
  return {
    ...fixture, teams, matches: [...history, ...finalRound],
    tournamentName: '瑞士輪合成賽事', division: { ...fixture.division, name: '示範組' }, eventDates: [day],
  };
}

function printSwissPhoto(extreme = false) {
  const { stages, matches, teams, tournamentName, division, eventDates } = swissPhotoFixture({ extreme });
  const sections = buildStageSections({
    stages, matches, teamNames: new Map(teams.map(team => [team.id, team.name])),
    teamOrder: teams.map(team => team.id),
  });
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, {
    sections, matches, teams, tournamentName, divisionName: division.name, venue: null, eventDates,
  }));
  const tables = html.match(/<table[^>]*>.*?<\/table>/g) ?? [];
  return { html, round: tables.find(table => table.includes('data-swiss-match="photo-109"')) ?? '' };
}

it('aligns all three record headings with the court and score columns in the photo scenario', () => {
  const { round } = printSwissPhoto();
  const empty = '<td aria-hidden="true"></td>';
  const headings = round.match(/<tr[^>]*>(?:<td aria-hidden="true"><\/td>)*<th[^>]*scope="row">.*?<\/tr>/g);
  expect(headings).toHaveLength(3);
  expect(headings?.[0]).toContain(`${empty}${empty}<th colSpan="4"`);
  for (const heading of headings?.slice(1) ?? []) {
    expect(heading).toContain(`>${empty}<th colSpan="4"`);
  }
  expect(round).not.toContain('colSpan="6"');
  expect(headings?.map(heading => heading.match(/<span>(\d 勝 \d 敗)<\/span><span>(\d+ 隊)<\/span>/)?.slice(1)))
    .toEqual([['2 勝 0 敗', '7 隊'], ['1 勝 1 敗', '14 隊'], ['0 勝 2 敗', '7 隊']]);
});

function separatorRows(html: string) {
  return html.match(/<tr[^>]*data-print-separator=""[^>]*>.*?<\/tr>/g) ?? [];
}

it('keeps the photo scenario match order and marks only the boundary after match 115', () => {
  const { round } = printSwissPhoto();
  const rows = round.match(/<tr[^>]*data-swiss-match="photo-\d+"[^>]*>.*?<\/tr>/g) ?? [];
  expect(rows.map(row => Number(row.match(/<td[^>]*>#(\d+)<\/td>/)?.[1])))
    .toEqual([109, 110, 111, 112, 113, 114, 115, 118, 119, 120, 121, 116, 122, 123]);
  const crossings = rows.filter(row => row.includes('跨組'));
  expect(crossings.map(row => row.match(/data-swiss-match="([^"]+)"/)?.[1])).toEqual(['photo-112', 'photo-121']);
  for (const row of crossings) expect(row.split('</td>').at(-3)).toContain('跨組');
  const separators = separatorRows(round);
  expect(separators).toHaveLength(1);
  expect(separators[0]).toContain('data-swiss-match="photo-118"');
  expect(separators[0]?.match(/<td[ >]/g)).toHaveLength(6);
});

it('prints the two estimates on separate lines while sharing each time cell across its eight rows', () => {
  const { round } = printSwissPhoto();
  expect([...round.matchAll(/rowSpan="(\d+)"[^>]*><span[^>]*>約<\/span><span[^>]*>(\d\d:\d\d)<\/span>/g)]
    .map(([, span, clock]) => [span, clock])).toEqual([['8', '13:00'], ['8', '13:50']]);
});

it('shares spare width between the teams and fits the maximum match number and a three-digit court', () => {
  const { html, round } = printSwissPhoto();
  expect(html.match(/<table[^>]*>/)?.[0]).toMatch(/data-swiss-match-no-digits="2" data-swiss-court-digits="2"/);
  expect(round.match(/<table[^>]*>/)?.[0]).toMatch(/data-swiss-match-no-digits="3" data-swiss-court-digits="2"/);
  const { round: extreme } = printSwissPhoto(true);
  const header = extreme.match(/<table[^>]*>/)?.[0];
  expect(header).toMatch(/data-swiss-match-no-digits="10" data-swiss-court-digits="3"/);
  const vars = Object.fromEntries([...(header ?? '').matchAll(/--swiss-([\w-]+):(\d+)px/g)]
    .map(([, name, width]) => [name, Number(width)]));
  const teamB = 690 - 60 - vars['match-no-w'] - vars['time-w'] - vars['court-w'] - vars['team-a-w'];
  expect(vars['team-a-w']).toBeGreaterThanOrEqual(188);
  expect(teamB).toBeGreaterThanOrEqual(218);
  expect(teamB - vars['team-a-w']).toBeGreaterThanOrEqual(30);
  expect(extreme.match(/<tr[^>]*data-swiss-match="photo-112"[^>]*>.*?<\/tr>/)?.[0])
    .toMatch(/>#2147483647<\/td>.*?>128<\/td>.*?data-winner="true">北海岸跨校社區全民體…<\/span>.*?跨組.*?<span>12<\/span> : <span data-winner="true">13<\/span>/);
});

function printSwissBatches({ manual = false, separateGroups = false } = {}) {
  const fixture = swissPrintFixture();
  const stage = { ...fixture.stages[0], config: { ...fixture.stages[0].config, roundCount: 2 } };
  const firstRound = fixture.matches.filter(match => match.roundNo === 1).slice(0, 14)
    .map(match => ({ ...match, scoreA: 13, scoreB: 7 }));
  const winners = firstRound.map(({ teamAId }) => teamAId);
  const losers = firstRound.map(({ teamBId }) => teamBId);
  const secondRound = fixture.matches.filter(match => match.roundNo === 2).slice(0, 14)
    .map((match, index) => {
      const teams = index < 7 ? winners : losers;
      const pair = index % 7 * 2;
      return {
        ...match, teamAId: teams[pair], teamBId: teams[pair + 1],
        matchNo: manual && index < 8 ? (index === 7 ? 15 : index + 16) : index + 15,
        courtNo: index % 8 + 1, scheduledAt: manual && index === 7 ? '2026-12-07T11:55:00+08:00'
          : index < 7 ? '2026-12-07T02:30:00Z'
          : index === 7 && !separateGroups ? '2026-12-07T10:30:00+08:00' : '2026-12-07T11:20:00+08:00',
        scoreA: null, scoreB: null, status: 'pending' as const,
      };
    });
  const matches = [...firstRound, ...secondRound];
  const sections = buildStageSections({ stages: [stage], matches,
    teamNames: new Map(fixture.teams.map(team => [team.id, team.name])),
    teamOrder: fixture.teams.map(team => team.id),
  });
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, {
    sections, matches, teams: fixture.teams, tournamentName: fixture.tournamentName,
    divisionName: fixture.division.name, venue: fixture.venue, eventDates: fixture.eventDates,
  }));
  return { html, roundTwo: html.split('>第 2 輪')[1], secondRound };
}

it('shares one time cell across the two record groups in the first batch of eight', () => {
  const { html, roundTwo, secondRound } = printSwissBatches();
  expect(html.match(/data-print-page=""/g)).toHaveLength(2);
  expect([...roundTwo.matchAll(/<td[^>]*rowSpan="(\d+)"[^>]*>(\d\d:\d\d)<\/td>/gi)]
    .map(([, span, time]) => [span, time])).toEqual([['9', '10:30'], ['6', '11:20']]);
  expect(roundTwo).toMatch(/<tr[^>]*><td aria-hidden="true"><\/td><th colSpan="4"[^>]*>.*?0 勝 1 敗/i);
  expect(roundTwo).toMatch(/<tr[^>]*>(?:<td aria-hidden="true"><\/td>){2}<th colSpan="4"[^>]*>.*?1 勝 0 敗/i);
  expect([...roundTwo.matchAll(/data-swiss-match="([^"]+)"/g)].map(([, id]) => id))
    .toEqual(secondRound.map(({ id }) => id));
  const separators = separatorRows(roundTwo);
  expect(separators).toHaveLength(1);
  expect(separators[0]).toContain(`data-swiss-match="${secondRound[8].id}"`);
});

it('draws one full-width separator on the record heading when both the group and time change', () => {
  const { roundTwo } = printSwissBatches({ separateGroups: true });
  const separators = separatorRows(roundTwo);
  expect(separators).toHaveLength(1);
  expect(separators[0]).toMatch(/>(?:<td aria-hidden="true"><\/td>){2}<th colSpan="4"[^>]*>.*?0 勝 1 敗/);
});

it('prints the manually delayed Swiss match after earlier matches in its own record group', () => {
  const { roundTwo, secondRound } = printSwissBatches({ manual: true });
  expect(roundTwo.indexOf('1 勝 0 敗')).toBeLessThan(roundTwo.indexOf('0 勝 1 敗'));
  expect([...roundTwo.matchAll(/data-swiss-match="([^"]+)"[^>]*><td[^>]*>(#\d+)<\/td>/g)]
    .map(([, id, number]) => [id, number])).toEqual([
    ...secondRound.slice(0, 7).map(({ id, matchNo }) => [id, `#${matchNo}`]),
    ...secondRound.slice(8).map(({ id, matchNo }) => [id, `#${matchNo}`]),
    [secondRound[7].id, '#15'],
  ]);
  expect(roundTwo).toMatch(/>#15<\/td><td[^>]*>11:55<\/td><td[^>]*>8<\/td>/);
});

it('sorts by date before pagination, repeats a merged time on the next page, and separates identical clock times on different dates', () => {
  const fixture = swissPrintFixture();
  const stage = { ...fixture.stages[0], config: { ...fixture.stages[0].config, roundCount: 1 } };
  const matches = Array.from({ length: 26 }, (_, index) => ({
    ...fixture.matches[0], id: `pagination-${index}`, matchKey: `swiss:r1:m${index + 1}`,
    matchNo: index === 25 ? 126 : index + 1, courtNo: index === 25 ? 128 : 1,
    scheduledAt: `2026-12-${index > 0 && index < 24 ? '07' : '08'}T10:30:00+08:00`,
    teamAId: `a-${index}`, teamBId: `b-${index}`,
  }));
  const sections = buildStageSections({ stages: [stage], matches, teamNames: new Map(), teamOrder: [] });
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, {
    sections, matches, teams: fixture.teams, tournamentName: fixture.tournamentName,
    divisionName: fixture.division.name, venue: fixture.venue, eventDates: fixture.eventDates,
  }));
  const pages = html.split('data-print-page=""').slice(1);
  expect(pages.map(page => [...page.matchAll(/data-swiss-match="pagination-(\d+)"/g)]
    .map(([, index]) => Number(index)))).toEqual([
    Array.from({ length: 21 }, (_, index) => index + 1),
    [22, 23, 0, 24, 25],
  ]);
  expect(pages.map(page => [...page.matchAll(/<td[^>]*rowSpan="(\d+)"[^>]*>10:30<\/td>/gi)]
    .map(([, span]) => Number(span)))).toEqual([[21], [2, 3]]);
  expect(separatorRows(pages[0])).toHaveLength(0);
  const separators = separatorRows(pages[1]);
  expect(separators).toHaveLength(1);
  expect(separators[0]).toContain('data-swiss-match="pagination-0"');
  const headers = pages.map(page => page.match(/<table[^>]*>/)?.[0]);
  for (const header of headers) expect(header).toMatch(/data-swiss-match-no-digits="3" data-swiss-court-digits="3"/);
  const widths = headers.map(header => header?.match(/style="([^"]+)"/)?.[1]);
  expect(widths[0]).toContain('--swiss-team-a-w:');
  expect(widths[1]).toBe(widths[0]);
});

it('starts a fresh time cell in the next Swiss round on the same page', () => {
  const fixture = swissPrintFixture();
  const stage = { ...fixture.stages[0], config: { ...fixture.stages[0].config, roundCount: 2 } };
  const matches = [1, 2].flatMap(roundNo => fixture.matches.filter(match => match.roundNo === roundNo).slice(0, 2)
    .map(match => ({ ...match, scheduledAt: '2026-12-07T10:30:00+08:00', exactTime: true,
      scoreA: null, scoreB: null, status: 'pending' as const })));
  const sections = buildStageSections({ stages: [stage], matches, teamNames: new Map(), teamOrder: [] });
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, {
    sections, matches, teams: fixture.teams, tournamentName: fixture.tournamentName,
    divisionName: fixture.division.name, venue: fixture.venue, eventDates: fixture.eventDates,
  }));
  expect(html.match(/data-print-page=""/g)).toHaveLength(1);
  const tables = html.match(/<table[^>]*>.*?<\/table>/g) ?? [];
  expect(tables).toHaveLength(2);
  for (const [index, table] of tables.entries()) {
    expect([...table.matchAll(/data-swiss-match="([^"]+)"/g)].map(([, id]) => id))
      .toEqual(matches.slice(index * 2, index * 2 + 2).map(({ id }) => id));
    expect(table.match(/<td[^>]*rowSpan="2"[^>]*>10:30<\/td>/gi)).toHaveLength(1);
  }
});
