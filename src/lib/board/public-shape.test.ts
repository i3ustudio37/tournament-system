import { describe, expect, it } from 'vitest';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { fixtureBracketBoard } from '@/lib/public/contract-fixture-bracket';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import { buildCharts } from '@participant/model/bracket';
import { buildStandings, buildLookup } from '@participant/model/view';
import { toBoardPublicSnapshot } from './public-shape';
import { buildOpsView } from './ops-model';
import { organizerFixture } from './ops-fixture';

describe('organizer → public model', () => {
  it.each([['round robin', fixtureBoard], ['single, double and grouped elimination', fixtureBracketBoard], ['Swiss', fixtureSwissBoard]] as const)('%s matches the public path including teams, scores and rounds', (_, fixture) => {
    const board = fixture();
    const { snapshot, ops } = organizerFixture(board);
    const organizer = toBoardPublicSnapshot(snapshot, ops, board.readAt);
    const published = toPublicTournamentV1(board);
    expect(organizer).toEqual(published);
    expect(buildCharts(organizer, buildLookup(organizer))).toEqual(buildCharts(published));
    expect(buildOpsView(snapshot, ops).charts).toEqual(buildCharts(published));
    expect(buildStandings(organizer)).toEqual(buildStandings(published));
    expect(JSON.stringify(organizer)).not.toContain('owner-should-not-leak');
    expect(organizer.matches.length).toBeGreaterThan(0);
  });
  it('forwards announcements, award places, tie resolutions and overrides', () => {
    const board = fixtureBoard();
    board.announcements = [{ id: 'a', body: '測試', createdAt: board.readAt }];
    board.awardSettings = [{ divisionId: 'div-1', awardPlaces: 3 }];
    const { snapshot, ops } = organizerFixture(board);
    expect(toBoardPublicSnapshot(snapshot, ops, board.readAt)).toEqual(toPublicTournamentV1(board));
  });
});
