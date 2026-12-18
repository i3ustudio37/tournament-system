export async function sweepWithdrawnForfeits(tournamentId: string, withdrawingTeamId?: string) {
 const { commitForfeitScore } = await import('./forfeit-core');
 const { listTeamWithdrawals, loadWithdrawalSnapshot, withdrawalCandidates } = await import('./withdrawal');
 const skipped: {matchNo: number | null; error: string}[] = [];
 const excluded = new Set<string>();
 const retried = new Set<string>();
 let applied = 0;
 if (!(await listTeamWithdrawals(tournamentId)).length) return {applied,skipped,remaining:0};
 let snapshot = await loadWithdrawalSnapshot(tournamentId);
 const candidatesFor = (current: typeof snapshot) => withdrawalCandidates(current,current.withdrawals,Boolean(withdrawingTeamId))
  .filter(({match}) => match.status !== 'playing' || match.teamAId === withdrawingTeamId || match.teamBId === withdrawingTeamId);
 const limit = Math.min(candidatesFor(snapshot).length+8,64);
 for (let iteration=0;iteration<limit;iteration++) {
  if (iteration > 0) snapshot = await loadWithdrawalSnapshot(tournamentId);
  const candidates = candidatesFor(snapshot);
  const candidate = candidates.find(({match}) => !excluded.has(match.id));
  if (!candidate) return {applied,skipped,remaining:candidates.length};
  const {match,stage,side,next} = candidate;
  const expected = {id:match.id,tournamentId,divisionId:stage.divisionId,stageId:match.stageId,matchKey:match.matchKey,
   teamAId:match.teamAId!,teamBId:match.teamBId!,scoreA:match.scoreA,scoreB:match.scoreB,endScores:match.endScores,status:match.status,actualStartedAt:match.actualStartedAt ?? null};
  try {
   const result = await commitForfeitScore(tournamentId,snapshot.revision,expected,next,side);
   if (result.ok) { applied++; continue; }
   if ((result.code === 'stale_target' || result.code === 'stale_revision') && !retried.has(match.id)) { retried.add(match.id); continue; }
   skipped.push({matchNo:match.matchNo ?? null,error:result.code});
  } catch {
   skipped.push({matchNo:match.matchNo ?? null,error:'unknown'});
  }
  excluded.add(match.id);
 }
 snapshot = await loadWithdrawalSnapshot(tournamentId);
 return {applied,skipped,remaining:candidatesFor(snapshot).length};
}
export async function sweepAfterWrite(tournamentId: string): Promise<void> {
 try { await sweepWithdrawnForfeits(tournamentId); }
 catch { /* A completed organizer write keeps its original response. */ }
}
