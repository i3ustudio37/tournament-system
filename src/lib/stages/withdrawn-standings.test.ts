// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DivisionStandingsView } from '@/app/(app)/t/[id]/d/[divisionId]/standings/DivisionStandingsView';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import { divisions, entries, snapshot, tournament } from '@/app/style-check/organizer-v2/standings/fixture';
import { NEW_SWISS_TIEBREAK_RULE } from '@/lib/engine';
import { defaultStageConfig } from './config';
import type { StageRecord } from './types';

vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(), changeStageStructure: vi.fn(), editStage: vi.fn(),
  previewStageStructureChange: vi.fn(), removeStage: vi.fn(), reorderStage: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({
  advanceToNextStage: vi.fn(), previewSeatReuse: vi.fn(), redrawAdvancement: vi.fn(), withdrawAdvancement: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/standings/override-actions', () => ({
  recordAdvancementOverride: vi.fn(), revertAdvancementOverride: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({
  deleteTieResolution: vi.fn(), recordTieResolution: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const division = { ...divisions[0], stageCount: 1 };
const stage: StageRecord = {
  id: 'open-swiss', divisionId: division.id, stageOrder: 1, name: '瑞士制',
  format: 'swiss', status: 'complete',
  config: { ...defaultStageConfig('swiss'), tiebreakRule: NEW_SWISS_TIEBREAK_RULE, roundCount: 3 },
};
const swissSnapshot = {
  ...snapshot,
  stages: [stage],
  teams: snapshot.teams.filter((team) => team.divisionId === division.id),
  matches: snapshot.matches.filter((match) => match.stageId === 'open-rr').map((match, index) => {
    const aWins = (match.teamAId ?? '') < (match.teamBId ?? '');
    return {
      ...match, stageId: stage.id, matchKey: `swiss:r${match.roundNo}:m${index % 2 + 1}`,
      scoreA: aWins ? 13 : 7, scoreB: aWins ? 7 : 13,
    };
  }),
};
const swissEntries = entries.filter((entry) => entry.stageId === 'open-rr').map((entry) => ({ ...entry, stageId: stage.id }));

function organizerHtml(withdrawnTeamIds?: ReadonlySet<string>) {
  return renderToStaticMarkup(createElement(DivisionStandingsView, {
    tournament, division, snapshot: swissSnapshot, entries: swissEntries,
    tieRevision: snapshot.revision, tieResolutions: [], overrides: [], overrideAudits: [],
    awardSettings: [], manualRankings: [], redrawSnapshots: new Map(),
    ...(withdrawnTeamIds === undefined ? {} : { withdrawnTeamIds }),
  }));
}

/** Snapshot the complete SSR bytes without storing the full page markup. */
function markupDigest(html: string) {
  return createHash('sha256').update(html).digest('hex');
}

describe('withdrawn Swiss teams in organizer standings', () => {
  it('keeps the other ranks, moves the withdrawn team last, and labels its row', () => {
    const rendered = document.createElement('div');
    rendered.innerHTML = organizerHtml(new Set(['open-2']));
    const rows = Array.from(rendered.querySelectorAll('.standings-block tbody tr'));
    expect(rows.map((row) => [
      row.querySelector('[data-team-id]')?.getAttribute('data-team-id'),
      row.querySelector('td:first-child span span')?.textContent,
    ])).toEqual([
      ['open-1', '1'], ['open-3', '3'], ['open-4', '4'], ['open-2', '—'],
    ]);
    expect(rows[3].querySelector('[data-team-id] + span')?.textContent).toBe('已退賽');
    expect(['.standings-block', '[data-print-standings-sheet]'].map(selector =>
      Array.from(rendered.querySelectorAll(selector), block => block.textContent)
        .join('\n').match(/已退賽/g)?.length ?? 0,
    )).toEqual([1, 1]);
  });

  it('keeps the organizer markup when withdrawal IDs are omitted', () => {
    // DivisionStandingsView now includes the print-only PrintStandingsSheet in its markup.
    expect(markupDigest(organizerHtml())).toMatchInlineSnapshot(`"56a626c0f5bcebfe441dd5ef43683a3bdd853a26a23518b9dd88cf179d13d7ae"`);
  });

  it('keeps the public standings markup', () => {
    const { stages, matches, teams } = swissSnapshot;
    const html = renderToStaticMarkup(createElement(PublicStandings, { stages, matches, teams, entries: swissEntries }));
    expect(markupDigest(html)).toMatchInlineSnapshot(`"5a0ca84a399732eaa733938d545a57eb45ef96ac93a587483e38ca4cc63eb36d"`);
  });
});
