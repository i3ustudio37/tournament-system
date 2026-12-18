/** #103 X1/X2/X5/X6/X7: printed schedule and bracket sheets lay out on paper. */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { buildStageSections } from '@/app/(app)/t/[id]/bracket/model';
import {
  placementRankLabel,
  printedPlacementRanks,
  PrintBracketSheets,
} from '@/app/(app)/t/[id]/bracket/PrintBracketSheets';
import { generateDoubleElimination, type Team } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';

const css = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
/** The body of the first `@media print` block. */
const printRules = (source: string) => source.slice(source.indexOf('@media print'));

const TEAMS: Team[] = Array.from({ length: 6 }, (_unused, index) => ({
  id: `00000000-0000-4000-8000-00000000000${index}`, name: `隊伍 ${index + 1}`, org: null, seed: index + 1,
}));

function doubleElimPrint(placementScope: number, teams = TEAMS): string {
  const config = { ...defaultStageConfig('double_elim'), placementScope } as StageRecord['config'];
  const stage: StageRecord = {
    id: 'de', divisionId: 'division-1', stageOrder: 1, name: '雙敗淘汰', format: 'double_elim', config, status: 'active',
  };
  const matches: MatchRecord[] = generateDoubleElimination(teams, config).matches.map((match, index) => ({
    id: `m${index}`, stageId: stage.id, matchKey: match.key, roundNo: match.round, groupNo: null,
    teamAId: match.a.kind === 'team' ? match.a.teamId : null, teamBId: match.b.kind === 'team' ? match.b.teamId : null,
    scoreA: null, scoreB: null, matchNo: index + 1, courtNo: 1, scheduledAt: '2026-08-15T09:00:00+08:00',
    exactTime: true, conditional: false, status: 'pending',
  }));
  const sections = buildStageSections({
    stages: [stage], matches, teamNames: new Map(teams.map((team) => [team.id, team.name])), teamOrder: teams.map((team) => team.id),
  });
  return renderToStaticMarkup(createElement(PrintBracketSheets, {
    sections, matches, teams, tournamentName: '補測', divisionName: '公開組', venue: null, eventDates: ['2026-08-15'],
  }));
}

describe('printed bracket sheet', () => {
  it('lists only the places inside the placement scope (X5)', () => {
    expect(printedPlacementRanks(2)).toEqual([1, 2]);
    expect(printedPlacementRanks(undefined)).toEqual([1, 2]);
    expect(printedPlacementRanks(4).map(placementRankLabel)).toEqual(['冠軍', '亞軍', '季軍', '殿軍']);
    expect(placementRankLabel(5)).toBe('第 5 名');

    const scopeTwo = doubleElimPrint(2);
    expect(scopeTwo).toContain('<span>亞軍</span>');
    expect(scopeTwo).not.toContain('季軍');
    expect(scopeTwo).not.toContain('殿軍');
    expect(doubleElimPrint(4)).toContain('<span>殿軍</span>');
  });

  it('keeps a write-in line under every place not yet decided', () => {
    expect(doubleElimPrint(4).match(/<strong>________________<\/strong>/g)).toHaveLength(4);
  });

  it('sizes the drawing to the right-most losers round, not the champion box (X7)', () => {
    const html = doubleElimPrint(2);
    const width = Number(/class="print-bracket-diagram" viewBox="0 0 (\d+(?:\.\d+)?) /.exec(html)?.[1]);
    const rightEdges = [...html.matchAll(/<rect x="(\d+(?:\.\d+)?)" y="[^"]+" width="(\d+(?:\.\d+)?)"/g)]
      .map(([, x, w]) => Number(x) + Number(w));
    expect(rightEdges.length).toBeGreaterThan(0);
    expect(Math.max(...rightEdges)).toBeLessThanOrEqual(width);
  });

  it('keeps a landscape sheet and its print-time footer on one page (X2)', () => {
    const rules = printRules(css('app/(app)/t/[id]/bracket/print/legacy-bracket-print.module.css'));
    expect(rules).toMatch(/\.print-sheet--landscape\)\s*\{[^}]*height:\s*192mm/);
    expect(rules).toMatch(/\.print-sheet--landscape \.print-sheet-content\)\s*\{[^}]*min-height:\s*0/);
    // A fixed height lets the browser scale the full 16-team drawing. The
    // sheet reserves 16mm for vertical padding and 43mm for the header,
    // footer, gaps, and title wrapping.
    const maxHeight = /\.print-bracket-diagram\)\s*\{[^}]*max-height:\s*(\d+)mm/.exec(rules)?.[1];
    expect(Number(maxHeight)).toBeGreaterThan(0);
    expect(Number(maxHeight)).toBeLessThanOrEqual(192 - 16 - 43);
  });

  it('draws a 16-team double elimination whole, both brackets in one scalable drawing', () => {
    const field: Team[] = Array.from({ length: 16 }, (_unused, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, name: `隊伍 ${index + 1}`, org: null, seed: index + 1,
    }));
    const html = doubleElimPrint(2, field);
    expect(html.match(/<svg[^>]*class="print-bracket-diagram"/g)).toHaveLength(1);
    expect(html).toContain('勝部');
    expect(html).toContain('敗部');
    expect(html.match(/class="print-bracket-match"/g)?.length).toBeGreaterThanOrEqual(29);
  });
});

describe('organizer print chrome', () => {
  it('prints the page itself white, so no grey band follows the last block (X6)', () => {
    expect(printRules(css('app/globals.css')))
      .toMatch(/body:has\(\[data-organizer-workspace\]\)\s*\{[^}]*background:\s*var\(--n-0\)/);
  });

  it('never prints the site footer (X2, X6)', () => {
    expect(printRules(css('app/(app)/t/[id]/OrganizerFlowShell.module.css')))
      .toMatch(/\.siteFooter\s*\{[^}]*display:\s*none/);
  });

  it('lays the schedule out in block flow so the bye list follows the table (X1)', () => {
    expect(printRules(css('app/(app)/t/[id]/schedule/print.css'))).toMatch(/\.schedule-page\s*\{[^}]*display:\s*block/);
    const timeline = printRules(css('components/ScheduleTimeline.module.css'));
    expect(timeline).toMatch(/\.printTimeline\s*\{\s*display:\s*block/);
    expect(timeline).not.toMatch(/\.printTimeline\s*\{\s*display:\s*grid/);
  });
});
