import type { ByeRule } from '@/lib/engine';
import { sameQualifiedInput, type AdvancementCandidate, type AdvancementDrawSnapshot } from './advance';

export type SeatReuseResult =
  | { kind: 'none' }
  | { kind: 'blocked'; reason: 'bye' | 'filler' | 'unmatched' }
  | { kind: 'reuse'; snapshot: AdvancementDrawSnapshot;
    swaps: { outTeamId: string; inTeamId: string; group: number; seed: number }[] };

/** Re-label current qualifiers while preserving every drawn position. Never mutates history. */
export function reseatWithdrawnSnapshot(input: {
  withdrawn: AdvancementDrawSnapshot;
  qualifiers: readonly AdvancementCandidate[];
  expectedFillers: readonly AdvancementDrawSnapshot['fillers'][number][] | 'needs-random';
  pairingRule: string | undefined;
  byeRule: ByeRule | undefined;
  groupCount: number;
}): SeatReuseResult {
  const { withdrawn: old, qualifiers, expectedFillers, pairingRule, byeRule, groupCount } = input;
  if (pairingRule !== 'draw-v1' || old.pairingRule !== pairingRule ||
      old.byeRule !== (byeRule ?? null) || old.sourceGroupCount !== groupCount ||
      old.qualified.length !== qualifiers.length) return { kind: 'none' };
  const blocked = (reason: 'bye' | 'filler' | 'unmatched'): SeatReuseResult => ({ kind: 'blocked', reason });
  const current = new Map(qualifiers.map((row) => [row.teamId, row]));
  const previous = new Map(old.qualified.map((row) => [row.teamId, row]));
  if (current.size !== qualifiers.length || previous.size !== old.qualified.length ||
      qualifiers.some((row) => row.group === null)) return blocked('unmatched');
  if (byeRule === 'draw' && old.byeTeamIds.some((id) => current.get(id)?.rank !== 1)) return blocked('bye');
  const outgoing = old.qualified.filter((row) => !current.has(row.teamId));
  const incoming = qualifiers.filter((row) => !previous.has(row.teamId));
  if (byeRule === 'fill-best-next') {
    if (expectedFillers === 'needs-random' || expectedFillers.length !== old.fillers.length ||
        expectedFillers.some((row, i) => {
          const was = old.fillers[i];
          return row.teamId !== was.teamId || row.group !== was.group || row.rank !== was.rank || row.order !== was.order;
        }) || old.fillers.some((row) => [...outgoing, ...incoming].some((changed) => changed.teamId === row.teamId))) {
      return blocked('filler');
    }
  }
  const swaps: Extract<SeatReuseResult, { kind: 'reuse' }>['swaps'] = [];
  const replacements = new Map<string, string>();
  const groups = new Set([...old.qualified, ...qualifiers].map((row) => row.group));
  for (const group of groups) {
    const out = outgoing.filter((row) => row.group === group).sort((a, b) => a.rank - b.rank);
    const next = incoming.filter((row) => row.group === group).sort((a, b) => a.rank - b.rank);
    if (out.length !== next.length) return blocked('unmatched');
    for (let i = 0; i < out.length; i++) {
      const seed = old.seeds.find((row) => row.teamId === out[i].teamId)?.seed;
      if (seed === undefined || group === null) return blocked('unmatched');
      replacements.set(out[i].teamId, next[i].teamId);
      swaps.push({ outTeamId: out[i].teamId, inTeamId: next[i].teamId, group, seed });
    }
  }
  const replace = (id: string) => replacements.get(id) ?? id;
  const snapshot: AdvancementDrawSnapshot = {
    ...old,
    inputTeamIds: old.inputTeamIds.map(replace).sort(),
    qualified: old.qualified.map((row) => {
      const next = current.get(replace(row.teamId))!;
      return { teamId: next.teamId, group: next.group!, rank: next.rank };
    }).sort((a, b) => a.group - b.group || a.rank - b.rank || (a.teamId < b.teamId ? -1 : a.teamId > b.teamId ? 1 : 0)),
    seeds: old.seeds.map((row) => {
      const teamId = replace(row.teamId);
      const next = current.get(teamId);
      return { ...row, teamId, ...(next ? { group: next.group!, rank: next.rank } : {}) };
    }),
    fillers: old.fillers.map((row) => ({ ...row })),
    byeTeamIds: old.byeTeamIds.map(replace),
    firstRound: old.firstRound.map((row) => ({ ...row,
      teamAId: row.teamAId === null ? null : replace(row.teamAId),
      teamBId: row.teamBId === null ? null : replace(row.teamBId),
    })),
  };
  return sameQualifiedInput(snapshot, qualifiers, 'draw-v1', byeRule, groupCount)
    ? { kind: 'reuse', snapshot, swaps: swaps.sort((a, b) => a.seed - b.seed) } : blocked('unmatched');
}
