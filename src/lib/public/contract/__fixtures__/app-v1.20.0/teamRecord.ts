/* eslint-disable */
// @ts-nocheck
// Source: 06b0430669b928002054eee06098f6059cfca6f2 apps/participant/src/model/teamRecord.ts
import type { PublicTournamentV1 } from '@contract/v1';
import { buildLookup, matchRow, type MatchRow } from './view';

export interface TeamRecordRow {
  match: MatchRow;
  status: 'done' | 'playing' | 'upcoming';
  score: string | null;
  result: '勝' | '敗' | '和' | null;
  opponent: MatchRow['a'];
}

export interface TeamRecordSection {
  stageId: string;
  title: string;
  matches: TeamRecordRow[];
}

/** 所有已排入本隊的非輪空場次；沿用賽程的狀態、比分與時間文字。 */
export function buildTeamRecord(snapshot: PublicTournamentV1, teamId: string): TeamRecordSection[] {
  const lookup = buildLookup(snapshot);
  return [...snapshot.stages].sort((a, b) => a.stageOrder - b.stageOrder).flatMap(stage => {
    const matches = snapshot.matches.filter(m => m.stageId === stage.id && !m.bye && (m.teamAId === teamId || m.teamBId === teamId))
      .sort((a, b) => {
        const timeA = a.scheduledAt ? Date.parse(a.scheduledAt) : Infinity;
        const timeB = b.scheduledAt ? Date.parse(b.scheduledAt) : Infinity;
        return (timeA === timeB ? 0 : timeA - timeB) || (a.matchNo ?? Infinity) - (b.matchNo ?? Infinity);
      }).map((m): TeamRecordRow => {
        const row = matchRow(lookup, m, snapshot.timeZone);
        const isA = m.teamAId === teamId;
        const mine = isA ? row.a : row.b;
        const opponent = isA ? row.b : row.a;
        const status = row.badge === 'done' ? 'done' : row.badge === 'playing' ? 'playing' : 'upcoming';
        return {
          match: row, status, opponent,
          score: isA || row.score === null ? row.score : row.score.split(' : ').reverse().join(' : '),
          result: status !== 'done' ? null : row.outcome === 'draw' ? '和' : mine.winner ? '勝' : opponent.winner ? '敗' : null,
        };
      });
    return matches.length ? [{ stageId: stage.id, title: matches[0].match.context, matches }] : [];
  });
}
