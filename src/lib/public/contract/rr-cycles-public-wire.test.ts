import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

import { GET } from '@/app/api/public/v1/tournaments/[code]/route';
import { readPublicPage } from '../page-data';
import { fixtureBoard, fixtureRules } from '../contract-fixture';
import { fixtureBracketBoard } from '../contract-fixture-bracket';
import { fixtureSwissBoard } from '../contract-fixture-swiss';
import { withChampionRoundCaption } from './__fixtures__/champion-round-caption';
import { compactSlotCopy } from './__fixtures__/compact-slot-copy';
import { toPublicTournamentV1 } from './to-v1';
import type { PublicStageSummaryV1, PublicTournamentV1 } from './v1';

vi.mock('server-only', () => ({}));
vi.mock('../page-data', () => ({ readPublicPage: vi.fn() }));
vi.mock('../intro-read', () => ({ readPublicBoardIntroPath: vi.fn().mockResolvedValue(null) }));
const flag = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/lib/engine/round-robin-cycles', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/engine/round-robin-cycles')>(),
  get ROUND_ROBIN_CYCLES_ENABLED() { return flag.enabled; },
}));

const fixtures = [
  { name: 'round-robin', board: fixtureBoard, summaryFixture: 'v1-fixture' },
  { name: 'elimination', board: fixtureBracketBoard, summaryFixture: 'v1-fixture-bracket' },
  { name: 'swiss', board: fixtureSwissBoard, summaryFixture: 'v1-fixture-swiss' },
  { name: 'closed-cycle-config', summaryFixture: 'v1-fixture', board: () => {
    const board = fixtureBoard();
    return { ...board, stages: board.stages.map((stage) => stage.format === 'round_robin'
      ? { ...stage, config: { ...stage.config, cycleCount: 2 } }
      : stage) };
  } },
  { name: 'not-found', board: () => null },
];

function stripTitleMeta(snapshot: PublicTournamentV1): PublicTournamentV1 {
  for (const match of snapshot.matches) delete match.titleMeta;
  return snapshot;
}

const revisedItemLabels = new Set(['分組', '輪次', '分數', '時間']);

function fixtureSnapshot(name: string): PublicTournamentV1 {
  return JSON.parse(readFileSync(new URL(`./__snapshots__/${name}.json`, import.meta.url), 'utf8'));
}

function hasGenericDestination(value: string): boolean {
  return /^(?:前 \d+ 名|共 \d+ 隊)晉級下一個階段(?=[。，]|$)/.test(value);
}

function withCurrentCompetitionCopy(lines: string[]): string[] {
  // All transport scenarios use the same rules fixture, even with other match data.
  const stages = fixtureSnapshot('v1-fixture').summary.flatMap((division) => division.stages);
  let stage: PublicStageSummaryV1 | undefined;
  return lines.flatMap((line, index) => {
    if (line.startsWith('　第 ')) {
      stage = stages.find(({ stageOrder, name }) => line.startsWith(`　第 ${stageOrder} 階段：${name}（`));
      expect(stage, line).toBeDefined();
      return [line];
    }
    if (!stage) return [line];
    if (lines[index - 1]?.startsWith('　第 ')) return [`　　${stage.formatLine}`];
    const item = /^　　([^：]+)：(.*)$/.exec(line);
    if (!item) return [line];
    const [, label, value] = item;
    if (label === '場地') return [];
    if (label === '晉級' && value === '這是最後一個階段，成績即為最終名次') return ['　　晉級：成績即為最終名次'];
    if (revisedItemLabels.has(label) || (label === '晉級' && hasGenericDestination(value))) {
      return [`　　${label}：${stage.items.find((entry) => entry.label === label)!.value}`];
    }
    return [line];
  });
}

/** Apply the approved summary and placement copy changes to the frozen bodies. */
function withCurrentCopy(body: string, summaryFixture: string): string {
  const old = JSON.parse(body) as PublicTournamentV1;
  const current = fixtureSnapshot(summaryFixture);
  for (const division of old.summary) {
    const updated = current.summary.find(({ divisionId }) => divisionId === division.divisionId)!;
    division.tiebreakers = updated.tiebreakers;
    division.tiebreakNote = updated.tiebreakNote;
    if (typeof division.estimateNote === 'string') division.estimateNote = null;
    for (const stage of division.stages) {
      const updatedStage = updated.stages.find(({ stageId }) => stageId === stage.stageId)!;
      stage.formatLine = updatedStage.formatLine;
      stage.tiebreakers = updatedStage.tiebreakers;
      stage.tiebreakNote = updatedStage.tiebreakNote;
      if (typeof stage.estimateNote === 'string') stage.estimateNote = null;
      stage.items = stage.items.filter(({ label }) => label !== '場地');
      for (const item of stage.items) {
        if (revisedItemLabels.has(item.label) || (item.label === '晉級' && hasGenericDestination(item.value))) {
          item.value = updatedStage.items.find(({ label }) => label === item.label)!.value;
        }
      }
    }
  }
  const competition = old.rules?.chapters.find(({ no }) => no === '九');
  if (competition) competition.autoLines = withCurrentCompetitionCopy(competition.autoLines);
  if (summaryFixture === 'v1-fixture-bracket') {
    const placementLabels = new Map([
      ['m-stage-se-pl:p3-4', '季軍賽'],
      ['m-stage-gde-gde:g1:pl:p5-6', 'A 組 5–6名賽'],
      ['m-stage-gde-gde:g2:pl:p5-6', 'B 組 5–6名賽'],
    ]);
    for (const match of old.matches) {
      Object.assign(match, compactSlotCopy(match));
      match.label = placementLabels.get(match.id) ?? match.label;
      if (match.bracket?.region === 'placement') match.bracket.roundLabel = '名次賽';
    }
  }
  const finalId = summaryFixture === 'v1-fixture-bracket' ? 'm-stage-se-se:r2:m1'
    : summaryFixture === 'v1-fixture' ? 'm-se:r1:m1'
    : null;
  return JSON.stringify(finalId ? withChampionRoundCaption(old, finalId) : old);
}

for (const fixture of fixtures) {
  const { name, board: makeBoard, summaryFixture } = fixture;
  const settings = name === 'closed-cycle-config' ? [false] : [false, true];
  it.each(settings)(`${name} matches the 5610e6cc response with current copy and the flag %s`, async (enabled) => {
    flag.enabled = enabled;
    const board = makeBoard();
    const code = board?.tournament.publicSlug ?? 'missing-event';
    const rules = fixtureRules();
    const baseline = JSON.parse(readFileSync(new URL(
      `./__snapshots__/rr-cycles-wire-5610e6cc-${name}.json`, import.meta.url,
    ), 'utf8'));
    const expectedBody = summaryFixture ? withCurrentCopy(baseline.body, summaryFixture) : baseline.body;
    vi.mocked(readPublicPage).mockResolvedValue({ board, rules });

    for (const query of ['', '?shape=cycles']) {
      const response = await GET(new Request(`http://localhost/api/public/v1/tournaments/${code}${query}`), {
        params: Promise.resolve({ code }),
      });
      expect(response.status).toBe(baseline.status);
      expect(Array.from(response.headers)).toEqual(baseline.headers);
      const body = await response.text();
      const dto = response.status === 200 ? JSON.parse(body) as PublicTournamentV1 : null;
      const compatible = dto?.matches.some((match) => match.titleMeta !== undefined) ? JSON.stringify(stripTitleMeta(dto)) : body;
      expect(compatible).toBe(expectedBody);
    }

    if (board !== null) {
      expect(JSON.stringify(stripTitleMeta(toPublicTournamentV1(board, rules)))).toBe(expectedBody);
    }
  });
}
