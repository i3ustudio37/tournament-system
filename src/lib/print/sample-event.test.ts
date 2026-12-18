// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { starfieldFixture } from '@/app/style-check/print/_fixtures/sample-event';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';

it('supplies the two-day, ten-court Swiss, grouped double elimination and dual-cycle sample with undated byes', () => {
  const { schedule, stages, matches, teams, entries } = starfieldFixture();
  expect(schedule.days).toHaveLength(2);
  expect(schedule.courts).toHaveLength(10);
  expect(teams.filter(team => team.divisionId === 'open')).toHaveLength(40);
  expect(teams.some(team => Array.from(team.name).length >= 25)).toBe(true);
  expect(matches.filter(match => match.stageId === 'open-swiss')).toHaveLength(60);
  expect(matches.some(match => match.stageId === 'open-final' && match.matchKey === 'pl:p3-4')).toBe(true);
  expect(entries.filter(entry => entry.stageId === 'open-final')).toHaveLength(16);
  expect(matches.filter(match => match.stageId === 'u13-rr')).toHaveLength(6);
  expect(schedule.divisions.map(({ divisionOrder, dayIndexes, courtNos }) => [divisionOrder, dayIndexes, courtNos]))
    .toEqual([[1, [0], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]], [2, [1], [9, 10]], [3, [1], [1, 2, 3, 4, 5, 6, 7, 8]]]);
  expect(teams.filter(team => team.divisionId === 'all-ages')).toHaveLength(28);
  expect(stages.find(stage => stage.id === 'all-ages-groups')?.config).toMatchObject({ groupCount: 8, advanceCount: 16 });
  const groupEntries = entries.filter(entry => entry.stageId === 'all-ages-groups');
  expect(Array.from({ length: 8 }, (_, index) => groupEntries.filter(entry => entry.groupNo === index + 1).length))
    .toEqual([3, 3, 3, 3, 4, 4, 4, 4]);
  const allAgesFinal = matches.filter(match => match.stageId === 'all-ages-final');
  expect(allAgesFinal).toHaveLength(16);
  expect(allAgesFinal.some(match => match.matchKey === 'pl:p3-4')).toBe(true);
  expect(matches.filter(match => match.stageId === 'all-ages-groups' && match.status === 'done')).toHaveLength(8);

  const bookings = new Set<string>();
  for (const match of matches) {
    const stage = stages.find(entry => entry.id === match.stageId)!;
    const division = schedule.divisions.find(entry => entry.id === stage.divisionId)!;
    if (match.scheduledAt) {
      const day = schedule.days[division.dayIndexes[0]];
      expect(match.scheduledAt.startsWith(day.date)).toBe(true);
      const booking = `${match.scheduledAt}/${match.courtNo}`;
      expect(bookings.has(booking)).toBe(false);
      bookings.add(booking);
    }
    if (match.courtNo !== null) expect(division.courtNos).toContain(match.courtNo);
    if (match.status !== 'pending') expect([match.teamAId, match.teamBId]).not.toContain(null);
  }

  const query = parseScheduleView({ view: 'list' }, schedule.divisions, schedule.days, stages);
  const data = buildScheduleInspection({
    stages, matches, resources: schedule, teamNames: new Map(teams.map(team => [team.id, team.name])),
  }, query.selection);
  expect(data.outsidePrintDays.map(day => day.date)).toEqual([]);
  expect(data.undatedPrintByes.map(bye => bye.stageId)).toEqual(['open-final']);
});

it('keeps distinct match numbers and scores for both cycles in the shared print entry', () => {
  const { tournament, schedule, stages, matches, teams, entries } = starfieldFixture();
  const print = buildBracketPrint({
    division: schedule.divisions[1], stageId: 'u13-rr', stages, matches, teams, entries,
    tournamentName: tournament.name, venue: tournament.venue, eventDates: schedule.days.map(day => day.date),
  });
  const [section] = print.sections;
  expect(section.kind).toBe('round_robin');
  if (section.kind !== 'round_robin') throw new Error('Expected a round-robin print section.');
  const [table] = section.tables;
  expect(table.entrants).toHaveLength(3);
  expect(table.cycleCells).toHaveLength(2);
  const played = print.matches.find(match => match.roundNo === 1)!;
  const pair = print.matches.filter(match =>
    (match.teamAId === played.teamAId && match.teamBId === played.teamBId) ||
    (match.teamAId === played.teamBId && match.teamBId === played.teamAId),
  ).sort((a, b) => a.roundNo - b.roundNo);
  expect(pair).toHaveLength(2);
  expect(pair[0].matchNo).not.toBe(pair[1].matchNo);
  const scores = pair.map(match => match.teamAId === played.teamAId
    ? `${match.scoreA} : ${match.scoreB}`
    : `${match.scoreB} : ${match.scoreA}`);
  expect(scores[0]).not.toBe(scores[1]);

  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(BracketInspectionPrint, print));
  const rowIndex = table.entrants.findIndex(team => team.id === played.teamAId);
  const columnIndex = table.entrants.findIndex(team => team.id === played.teamBId);
  const rows = host.querySelectorAll<HTMLTableRowElement>('[data-print-cross-table] tbody tr');
  const lines = [...rows[rowIndex].cells[columnIndex + 1].children];
  expect(lines.map(line => [...line.children].map(span => span.textContent)))
    .toEqual(pair.map((match, index) => [`#${match.matchNo}`, scores[index]]));
});
