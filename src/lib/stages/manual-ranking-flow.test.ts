import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({ recordTieResolution: vi.fn(), deleteTieResolution: vi.fn() }));
import { rrConfirmationFixture, swissConfirmationFixture, confirmedRecords } from './group-confirmation-fixture';
import { confirmationGroups, groupRankingChangeGuard } from './group-confirmation';
import { rankingBasis } from '@/lib/engine/manual-ranking';
import { sourceAdvancement } from '@/app/(app)/t/[id]/standings/source-advancement';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import { buildStandingsView } from '@/lib/board/ops-model';
import { organizerFixture } from '@/lib/board/ops-fixture';
it.each([['grouped RR', () => rrConfirmationFixture(2)], ['one-table RR', rrConfirmationFixture], ['Swiss', swissConfirmationFixture]] as const)('%s has the same manual ranks in board, public contract, page and advancement', (_label, make) => {
  const b = make(); const stage = b.stages[0];
  const groups = confirmationGroups(stage, b);
  b.manualRankings = groups.map(g => ({ stageId: stage.id, groupNo: g.groupNo, teamIds: g.ranking.map(r => r.teamId).reverse(), basis: rankingBasis(g.ranking) }));
  const { snapshot, ops } = organizerFixture(b);
  const view = buildStandingsView(snapshot, ops, stage.id);
  const api = toPublicTournamentV1(b);
  const publicTables = api.results.standings.filter(t => t.stageId === stage.id);
  const source = sourceAdvancement(stage, b.matches, b.entries, b.teams, b.tieResolutions ?? [], b.manualRankings);
  const page = renderToStaticMarkup(createElement(PublicStandings, { ...b }));
  for (let i=0; i < groups.length; i++) {
    const manual = b.manualRankings[i];
    expect(view.tables[i].rows.map(r => r.teamId)).toEqual(manual.teamIds);
    expect(publicTables[i].rows.map(r => r.teamId)).toEqual(manual.teamIds);
    expect(source.sourceStandings.filter(r => (r.group ?? 0) === manual.groupNo).map(r => r.teamId)).toEqual(manual.teamIds);
    for (const row of publicTables[i].rows) expect(row).not.toHaveProperty('manual');
    // A displayed table's rank cells precede the same ordered team names.
    const names = manual.teamIds.map(id => b.teams.find(t => t.id === id)!.name);
    const table = [...page.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g)].map(m => m[1]).find(t => names.every(name => t.includes(name)))!;
    expect(table).toBeDefined();
    expect(table.indexOf(names[0])).toBeLessThan(table.indexOf(names[1]));
  }
});
it('retains manual ranking and confirmation after a score edit with unchanged automatic order, invalidates and revives with changed order', () => {
  const b = rrConfirmationFixture(2); const stage = b.stages[0];
  b.manualRankings = confirmationGroups(stage, b).map(g => ({ stageId: stage.id, groupNo: g.groupNo, teamIds: g.ranking.map(r => r.teamId), basis: rankingBasis(g.ranking) }));
  b.groupConfirmations = confirmedRecords(b);
  const original = structuredClone(b.matches);
  b.matches[0].scoreB = 7;
  expect(confirmationGroups(stage, b).every(g => g.confirmed)).toBe(true);
  b.matches[0].scoreA = 1;
  expect(confirmationGroups(stage, b)[0]).toMatchObject({ confirmed: false, invalid: true });
  b.matches = original;
  expect(confirmationGroups(stage, b).every(g => g.confirmed)).toBe(true);
  b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
  expect(groupRankingChangeGuard(stage, b, b.matches.map((m,i) => i ? m : { ...m, scoreB: 7 }))).toBeNull();
  expect(groupRankingChangeGuard(stage, b, b.matches.map((m,i) => i ? m : { ...m, scoreA: 1 }))).toContain('名次會改變');
});
