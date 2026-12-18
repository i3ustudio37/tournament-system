import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { buildStageSections } from '@/app/(app)/t/[id]/bracket/model';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { renderEliminationSheet } from '@/app/(app)/t/[id]/bracket/print/EliminationSheet';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { starfieldFixture } from '@/app/style-check/print/_fixtures/sample-event';
import { bracketPrintFixture } from '@/app/style-check/print/bracket/fixture';
import { legacyBaselineFixture } from '@/app/style-check/print/legacy-baseline/fixture';

const longName = '北海岸跨校社區全民體育石球聯合代表隊冬季交流錦標賽挑戰組';

function renderLongNameSample() {
  const { division, stages, matches, teams, eventName } = legacyBaselineFixture('single-elim');
  const teamNames = new Map(teams.map(team => [team.id, team.seed === 1 ? longName : team.name]));
  const [section] = buildStageSections({ stages, matches, teamNames, teamOrder: teams.map(team => team.id) });
  if (section.kind !== 'elimination') throw new Error('Expected an elimination stage');
  return renderEliminationSheet({
    section, stageMatches: matches, teamNames, tournamentName: eventName,
    divisionName: division.name, eventMeta: '', eventDates: [], venue: null,
  });
}

it('contains the long name in a fixed-size HTML match cell', () => {
  const { content, legacy } = renderLongNameSample();
  const html = renderToStaticMarkup(createElement('div', null, content));
  expect(legacy).toBe(false);
  expect(html).not.toContain('print-bracket-team');
  expect(html).toContain(longName);
  expect(html).toContain('data-match-key="se:r1:m1"');
});

it.each([8, 16])('prints a %i-team bracket on one landscape page', size => {
  const fixture = bracketPrintFixture(size);
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, buildBracketPrint(fixture)));
  expect(html.match(/data-print-page=""/g)).toHaveLength(1);
  expect(html).toContain('size: 297mm 210mm');
  expect(html.match(/data-match-key="/g)).toHaveLength(fixture.matches.length);
  expect(html.match(/data-winner="true"/g)).toHaveLength(2);
  expect(html).toMatch(/>冠軍<\/span><\/span><strong[^>]*><\/strong>/);
  expect(html).toMatch(/>季軍<\/span><\/span><strong[^>]*><\/strong>/);
  expect(html).not.toMatch(/____|勝隊|待定|WIN/);
});

it.each([[8, 1], [16, 1], [32, 2], [64, 4]])('prints compact dates in every %i-team bracket header', (size, pageCount) => {
  const fixture = bracketPrintFixture(size);
  const dateCases = [
    { eventDates: fixture.eventDates, expected: '12/7（一）' },
    { eventDates: ['2026-12-08', ...fixture.eventDates], expected: '12/7（一） – 12/8（二）' },
  ];
  for (const { eventDates, expected } of dateCases) {
    const print = buildBracketPrint({ ...fixture, eventDates, venue: '市立體育館' });
    const html = renderToStaticMarkup(createElement(BracketInspectionPrint, print));
    const headerDetails = [...html.matchAll(/<\/h2><span[^>]*>([^<]*)(?:<span data-print-range="" hidden="">[^<]*<\/span>)?<\/span>/g)]
      .map(([, detail]) => detail);
    expect(headerDetails).toEqual(Array(pageCount).fill(`${expected} · 市立體育館`));
  }
});

it('keeps the time and court above an unnumbered match', () => {
  const fixture = bracketPrintFixture(8);
  const matches = fixture.matches.map(match => match.matchKey === 'se:r1:m1' ? { ...match, matchNo: null } : match);
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, buildBracketPrint({ ...fixture, matches })));
  expect(html).toMatch(/data-match-key="se:r1:m1"[^>]*><span[^>]*>09:50 · 場地 1<\/span>/);
});

it.each([
  ['double-elim', '3–4名賽'],
  ['single-elim', '季軍賽'],
] as const)('prints an unnumbered legacy placement match for %s', (sample, label) => {
  const { division, stages, matches, teams, eventName } = legacyBaselineFixture(sample);
  const placement = { ...matches[0], id: 'third', matchKey: 'pl:p3-4', matchNo: null };
  const stageMatches = [...matches.filter(match => match.matchKey !== placement.matchKey), placement];
  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  const [section] = buildStageSections({ stages, matches: stageMatches, teamNames, teamOrder: teams.map(team => team.id) });
  if (section.kind !== 'elimination') throw new Error('Expected an elimination stage');
  const { content } = renderEliminationSheet({
    section, stageMatches, teamNames, tournamentName: eventName,
    divisionName: division.name, eventMeta: '', eventDates: [], venue: null,
  });
  const html = renderToStaticMarkup(createElement('div', null, content));
  if (sample === 'double-elim') {
    expect(html).toMatch(new RegExp(`class="print-bracket-match-meta"[^>]*>${label} · 場地 1 · 09:00<`));
  } else {
    expect(html).toMatch(new RegExp(`data-match-key="pl:p3-4"[^>]*><span[^>]*>${label} · 09:00 · 場地 1<`));
  }
});

it('prints the undetermined time above the unnumbered Starfield walkover', () => {
  const { tournament, schedule, stages, matches, teams, entries } = starfieldFixture();
  const print = buildBracketPrint({
    tournamentName: tournament.name, venue: tournament.venue, eventDates: schedule.days.map(day => day.date),
    division: schedule.divisions[0], stageId: 'open-final', stages, matches, teams, entries,
  });
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, print));
  expect(html).toMatch(/data-match-key="se:r1:m1"[^>]*><span[^>]*>時間未定<\/span>/);
  expect(html).toMatch(/data-match-key="se:r1:m2"[^>]*><span[^>]*>#62 · 時間未定 · 場地 2<\/span>/);
});

function printTiles(size: 32 | 64) {
  const fixture = bracketPrintFixture(size);
  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, buildBracketPrint(fixture)));
  for (const match of fixture.matches) {
    expect(html.split(`data-match-key="${match.matchKey}"`)).toHaveLength(2);
  }
  return html.match(/<section[^>]+data-tile="[^"]+"[^>]*>.*?<\/section>/g) ?? [];
}

it('splits 32 teams left to right with matching seam endpoints and positions', () => {
  const [left, right, ...extra] = printTiles(32);
  expect(extra).toHaveLength(0);
  expect(left).toContain('拼貼 · 左</span>');
  expect(left).not.toContain('剪下');
  expect(left).toContain('x1="672" y1="321" x2="1027" y2="321"');
  expect(right).toContain('拼貼 · 右</span>');
  expect(right).toContain('沿左緣虛線剪下，貼齊第 1 張');
  expect(right).toContain('x1="0" y1="321" x2="15" y2="321"');
});

it('splits 64 teams into four labelled corners with only connectors crossing the seams', () => {
  const tiles = printTiles(64);
  expect(tiles).toHaveLength(4);
  ['左上', '右上', '左下', '右下'].forEach((position, index) => {
    expect(tiles[index]).toContain(`拼貼 · ${position}</span>`);
  });
  const [topLeft, topRight, bottomLeft, bottomRight] = tiles;
  expect(topLeft).not.toContain('剪下');
  expect(topRight).toContain('沿左緣虛線剪下，貼齊第 1 張');
  expect(bottomLeft).toContain('沿上緣虛線剪下，貼齊第 1 張');
  expect(bottomRight).toContain('沿左緣、上緣虛線剪下，貼齊第 2、3 張');
  expect(topLeft).toMatch(/data-match-key="se:r5:m1" data-align="left" style="left:696px;top:554px"/);
  expect(topRight).toMatch(/data-match-key="se:r5:m2" data-align="right" style="left:15px;top:554px"/);
  expect(topLeft).toContain('冠軍賽');
  expect(bottomLeft).toContain('季軍賽');
  expect(topLeft).toContain('x1="846" y1="581" x2="1027" y2="581"');
  expect(topRight).toContain('x1="0" y1="581" x2="15" y2="581"');
  expect(topLeft).toContain('x1="684" y1="321" x2="684" y2="620"');
  expect(bottomLeft).toContain('x1="684" y1="0" x2="684" y2="313"');
  expect(topRight).toContain('x1="177" y1="321" x2="177" y2="620"');
  expect(bottomRight).toContain('x1="177" y1="0" x2="177" y2="313"');
});
