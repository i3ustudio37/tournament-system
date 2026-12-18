import { describe, expect, it } from 'vitest';

import type { PublicTournamentV1 } from './contract/v1';
import { toPublicTournamentV1 } from './contract/to-v1';
import { fixtureBoard } from './contract-fixture';
import { buildFollowSummary, currentFollowedIds, formatMatchClock } from './follow-summary';

function snapshot(): PublicTournamentV1 {
  return toPublicTournamentV1(fixtureBoard(), null);
}

describe('我的賽況 summary', () => {
  it('lists a match both followed teams play only once', () => {
    const snap = snapshot();
    const shared = snap.matches.find((m) => m.matchKey === 'rr:g1:r3:m1')!;
    const summary = buildFollowSummary(snap, [shared.teamAId!, shared.teamBId!]);
    expect(summary.matches).toHaveLength(1);
    expect(summary.matches[0]).toMatchObject({ id: shared.id, kind: 'next', followedTeamIds: [shared.teamAId, shared.teamBId] });
    expect(summary.matches[0].teamA).toBe(snap.teams.find((t) => t.id === shared.teamAId)!.name);
  });

  it('prefers the match being played, then the next, then the last one', () => {
    const snap = snapshot();
    const own = snap.matches.filter((m) => m.teamAId === snap.matches[0].teamAId && !m.bye);
    const team = snap.matches[0].teamAId!;
    expect(buildFollowSummary(snap, [team]).matches[0].kind).toBe('next');

    const playing = { ...snap, matches: snap.matches.map((m) => (m.id === own[1].id ? { ...m, status: 'playing' as const } : m)) };
    expect(buildFollowSummary(playing, [team]).matches[0]).toMatchObject({ kind: 'playing', id: own[1].id });

    const finished = { ...snap, matches: snap.matches.map((m) => (m.teamAId === team || m.teamBId === team ? { ...m, status: 'done' as const } : m)) };
    expect(buildFollowSummary(finished, [team]).matches[0].kind).toBe('last');
  });

  it('lists a followed team without matches as idle, and drops teams no longer on the roster', () => {
    const snap = snapshot();
    const lonely = { ...snap, matches: [] };
    const team = snap.teams[0];
    expect(buildFollowSummary(lonely, [team.id])).toEqual({ matches: [], idle: [{ teamId: team.id, name: team.name }] });
    expect(currentFollowedIds(snap, [team.id, '99999999-9999-4999-8999-999999999999'])).toEqual([team.id]);
  });

  it('formats the time in the snapshot zone, marking estimates', () => {
    expect(formatMatchClock('2026-08-01T01:00:00.000Z', 'Asia/Taipei')).toBe('8/1 09:00');
    expect(formatMatchClock('not a date', 'Asia/Taipei')).toBeNull();
    const snap = snapshot();
    const estimated = snap.matches.find((m) => !m.exactTime && m.scheduledAt !== null && m.teamAId !== null);
    if (estimated) {
      expect(buildFollowSummary(snap, [estimated.teamAId!]).matches.some((row) => row.time.startsWith('約 '))).toBe(true);
    }
  });
});
