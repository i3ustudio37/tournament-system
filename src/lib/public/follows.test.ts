import { describe, expect, it } from 'vitest';

import {
  clearStaleTeams,
  decodeFollows,
  emptyFollows,
  encodeFollows,
  followedTeamIds,
  followTeam,
  joinTournament,
  MAX_TEAMS_PER_TOURNAMENT,
  MAX_TOURNAMENTS,
  migrateLegacyMyTeams,
  parseTournamentCodeInput,
  removeTournament,
  staleFollowedTeamIds,
  unfollowTeam,
} from './follows';
import { followedTeamsHighlightFor, publicTeamStorageKey, trustedFollowedTeamIds } from './my-team';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-10-10T10:00:00Z');

describe('parseTournamentCodeInput', () => {
  it.each([
    ['2026-open-k3m9px', '2026-open-k3m9px'],
    ['  2026-OPEN-K3M9PX  ', '2026-open-k3m9px'],
    ['https://example.com/p/2026-open-k3m9px', '2026-open-k3m9px'],
    ['https://example.com/p/2026-Open-K3M9PX/rules?view=now#x', '2026-open-k3m9px'],
    ['example.com/p/2026-open-k3m9px', '2026-open-k3m9px'],
    ['/p/2026-open-k3m9px', '2026-open-k3m9px'],
  ])('accepts %j', (raw, code) => {
    expect(parseTournamentCodeInput(raw)).toBe(code);
  });

  it.each(['', '   ', 'abc', 'has space', '中文代碼123', 'https://example.com/t/abcdefgh', 'a'.repeat(65), 'abc_def!'])(
    'rejects %j the same way (null)',
    (raw) => {
      expect(parseTournamentCodeInput(raw)).toBeNull();
    },
  );
});

describe('follow state', () => {
  it('joins once, updates the name, and removes with its teams', () => {
    const joined = joinTournament(emptyFollows(), 'summer-cup', '夏季盃', NOW);
    expect(joined.outcome).toBe('joined');
    const again = joinTournament(joined.state, 'summer-cup', '夏季盃 2026', NOW);
    expect(again.outcome).toBe('updated');
    expect(again.state.tournaments).toEqual([{ code: 'summer-cup', name: '夏季盃 2026', teamIds: [], addedAt: NOW.toISOString() }]);
    expect(removeTournament(again.state, 'summer-cup').tournaments).toEqual([]);
  });

  it('follows several teams per tournament, joining it on the first follow', () => {
    let state = emptyFollows();
    state = followTeam(state, 'summer-cup', '夏季盃', A, [A, B, C], NOW).state;
    state = followTeam(state, 'summer-cup', '夏季盃', B, [A, B, C], NOW).state;
    expect(followTeam(state, 'summer-cup', '夏季盃', B, [A, B, C], NOW).outcome).toBe('already');
    state = followTeam(state, 'winter-cup', '冬季盃', C, [C], NOW).state;
    expect(followedTeamIds(state, 'summer-cup')).toEqual([A, B]);
    expect(followedTeamIds(state, 'winter-cup')).toEqual([C]);
    state = unfollowTeam(state, 'summer-cup', A);
    expect(followedTeamIds(state, 'summer-cup')).toEqual([B]);
  });

  it('only follows a UUID on the current roster', () => {
    expect(followTeam(emptyFollows(), 'summer-cup', '', 'team-a', ['team-a']).outcome).toBe('invalid');
    expect(followTeam(emptyFollows(), 'summer-cup', '', A, [B]).outcome).toBe('invalid');
  });

  it('enforces the same limits as the App', () => {
    let state = emptyFollows();
    for (let i = 0; i < MAX_TOURNAMENTS; i += 1) state = joinTournament(state, `cup-${String(i).padStart(4, '0')}`, '', NOW).state;
    expect(joinTournament(state, 'one-more', '', NOW).outcome).toBe('limit');
    expect(followTeam(state, 'one-more', '', A, [A]).outcome).toBe('limit');

    const ids = Array.from({ length: MAX_TEAMS_PER_TOURNAMENT + 1 }, (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`);
    let full = emptyFollows();
    for (const id of ids.slice(0, -1)) full = followTeam(full, 'summer-cup', '', id, ids).state;
    expect(followTeam(full, 'summer-cup', '', ids.at(-1)!, ids).outcome).toBe('limit');
  });

  it('flags and clears stale teams only when asked', () => {
    let state = followTeam(emptyFollows(), 'summer-cup', '', A, [A, B]).state;
    state = followTeam(state, 'summer-cup', '', B, [A, B]).state;
    const entry = state.tournaments[0];
    expect(staleFollowedTeamIds(entry, [B])).toEqual([A]);
    expect(followedTeamIds(clearStaleTeams(state, 'summer-cup', [B]), 'summer-cup')).toEqual([B]);
    expect(clearStaleTeams(state, 'summer-cup', [A, B])).toBe(state);
  });
});

describe('migrateLegacyMyTeams', () => {
  const legacy: [string, string | null][] = [
    [publicTeamStorageKey('/p/summer-cup'), A],
    [publicTeamStorageKey('/p/winter-cup'), B],
    [publicTeamStorageKey('/t/0b6f3c1e-4a2d-4f7b-9c1a-2e3d4f5a6b7c/public'), C],
    [publicTeamStorageKey('/p/bad'), C],
    [publicTeamStorageKey('/p/broken-cup'), 'team-a'],
    ['bocce-theme', 'dark'],
  ];

  it('turns each public "my team" into a follow, once', () => {
    const migrated = migrateLegacyMyTeams(emptyFollows(), legacy, NOW);
    expect(migrated.legacyMigrated).toBe(true);
    expect(migrated.tournaments.map((t) => [t.code, t.teamIds])).toEqual([
      ['summer-cup', [A]],
      ['winter-cup', [B]],
    ]);

    // Unfollowing afterwards sticks: the legacy key is still there but not read again.
    const unfollowed = unfollowTeam(migrated, 'summer-cup', A);
    expect(migrateLegacyMyTeams(unfollowed, legacy, NOW)).toBe(unfollowed);
  });

  it('merges into existing follows without duplicating', () => {
    const existing = followTeam(emptyFollows(), 'summer-cup', '夏季盃', A, [A]).state;
    const migrated = migrateLegacyMyTeams(existing, legacy, NOW);
    expect(migrated.tournaments[0]).toMatchObject({ code: 'summer-cup', name: '夏季盃', teamIds: [A] });
  });
});

describe('decodeFollows', () => {
  it('round-trips', () => {
    const state = followTeam(emptyFollows(), 'summer-cup', '夏季盃', A, [A], NOW).state;
    expect(decodeFollows(encodeFollows(state))).toEqual(state);
  });

  it.each([null, '', 'not json', '42', '{"schemaVersion":2,"tournaments":[]}', '{"schemaVersion":1}'])(
    'falls back to empty for %j',
    (text) => {
      expect(decodeFollows(text)).toEqual(emptyFollows());
    },
  );

  it('drops tampered entries but keeps the rest', () => {
    const text = JSON.stringify({
      schemaVersion: 1,
      legacyMigrated: true,
      tournaments: [
        { code: 'summer-cup', name: 7, teamIds: [A, A, 'x"] * {}', 42, B] },
        { code: 'summer-cup', teamIds: [C] },
        { code: '../../etc', teamIds: [A] },
        null,
        { code: 'winter-cup', name: 'x'.repeat(500), teamIds: 'nope' },
      ],
    });
    const state = decodeFollows(text);
    expect(state.legacyMigrated).toBe(true);
    expect(state.tournaments).toEqual([
      { code: 'summer-cup', name: '', teamIds: [A, B], addedAt: '' },
      { code: 'winter-cup', name: 'x'.repeat(200), teamIds: [], addedAt: '' },
    ]);
  });
});

describe('followed-team highlight', () => {
  const escape = (value: string) => value;

  it('trusts only UUIDs on this board, deduplicated', () => {
    expect(trustedFollowedTeamIds([A, 'x', A, C, 42], [A, B])).toEqual([A]);
  });

  it('marks every followed team with one rule list', () => {
    const css = followedTeamsHighlightFor([A, B], [A, B, C], escape)!;
    expect(css).toContain(`[data-team-id="${A}"], [data-team-id="${B}"] { background-color`);
    expect(css).toContain(`rect[data-team-id="${A}"], rect[data-team-id="${B}"] { fill`);
    expect(css).toContain(`[data-my-team-row]:has([data-team-id="${A}"]), [data-my-team-row]:has([data-team-id="${B}"])`);
    expect(css).not.toContain(C);
    expect(followedTeamsHighlightFor([C], [A], escape)).toBeNull();
  });
});
