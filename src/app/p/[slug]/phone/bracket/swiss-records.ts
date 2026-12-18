import type { BracketCard, BracketRound } from '@participant/model/bracket';

interface Record { won: number; lost: number }
export interface SwissGroup extends Record {
  key: string;
  teamCount: number;
  matches: { card: BracketCard; crossGroup: boolean }[];
}
const compare = (a: Record, b: Record) => b.won - a.won || a.lost - b.lost;
const recordKey = (record: Record) => `${record.won}:${record.lost}`;

/** App 最終版 swissRounds：卡片只看本輪之前，順位仍由既有 standings 提供。 */
export function swissRounds(rounds: readonly BracketRound[]): { round: BracketRound; groups: SwissGroup[] }[] {
  const records = new Map<string, Record>();
  const get = (id: string | null): Record => id === null ? { won: 0, lost: 0 } : records.get(id) ?? { won: 0, lost: 0 };
  return rounds.map((round) => {
    const teams = new Set(round.matches.flatMap(({ row }) => [row.a.teamId, row.b.teamId]).filter((id): id is string => id !== null));
    const groups = new Map<string, SwissGroup>();
    for (const card of round.matches) {
      const a = get(card.row.a.teamId), b = get(card.row.b.teamId);
      const record = card.row.a.teamId === null ? b : card.row.b.teamId === null ? a : compare(a, b) <= 0 ? a : b;
      const key = recordKey(record);
      const group = groups.get(key) ?? { ...record, key, teamCount: [...teams].filter((id) => recordKey(get(id)) === key).length, matches: [] };
      group.matches.push({ card, crossGroup: card.row.a.teamId !== null && card.row.b.teamId !== null && recordKey(a) !== recordKey(b) });
      groups.set(key, group);
    }
    const result = { round, groups: [...groups.values()].sort(compare) };
    for (const { row } of round.matches) {
      if (row.badge === 'bye') {
        const id = row.a.teamId ?? row.b.teamId;
        if (id) records.set(id, { ...get(id), won: get(id).won + 1 });
      } else if (row.badge === 'done' && (row.a.winner || row.b.winner)) {
        for (const side of [row.a, row.b]) if (side.teamId) {
          const record = get(side.teamId);
          records.set(side.teamId, { won: record.won + Number(side.winner), lost: record.lost + Number(!side.winner) });
        }
      }
    }
    return result;
  });
}
