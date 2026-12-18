vi.mock('@/lib/stages/group-confirmation-guard', () => ({ rollbackConfirmationGuard: vi.fn(async () => null) }));
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}));
vi.mock('@/lib/supabase/auth',()=>({requireUser:async()=>({id:'owner'})}));
vi.mock('@/lib/stages/repository',async(importOriginal)=>({...await importOriginal<typeof import('@/lib/stages/repository')>(),rollbackCorrectMatchScore:mocks.rollback}));
const mocks = vi.hoisted(()=>({listTeamWithdrawals:vi.fn(),loadWithdrawalSnapshot:vi.fn(),commit:vi.fn(),rollback:vi.fn(),preview:vi.fn(),writeWithdrawal:vi.fn()}));
vi.mock('./withdrawal',async(importOriginal)=>({...await importOriginal<typeof import('./withdrawal')>(),listTeamWithdrawals:mocks.listTeamWithdrawals,loadWithdrawalSnapshot:mocks.loadWithdrawalSnapshot,previewWithdrawal:mocks.preview,writeWithdrawal:mocks.writeWithdrawal}));
vi.mock('./forfeit-core',async(importOriginal)=>({...await importOriginal<typeof import('./forfeit-core')>(),commitForfeitScore:mocks.commit}));
vi.mock('./repository',()=>({getTournamentDetail:async()=>({id:'t'})}));
import { sweepAfterWrite,sweepWithdrawnForfeits } from './withdrawal-sweep';
import { withdrawalCandidates } from './withdrawal';
import { defaultStageConfig } from '@/lib/stages/config';
import type { ScoredMatchRecord } from '@/lib/stages/results';
import type { StageRecord } from '@/lib/stages/types';
const stage: StageRecord={id:'s',divisionId:'d',stageOrder:1,name:'RR',format:'round_robin',config:defaultStageConfig('round_robin'),status:'active'};
function match(n:number,patch:Partial<ScoredMatchRecord>={}):ScoredMatchRecord {
 return {id:`m${n}`,stageId:'s',matchKey:`rr:r1:m${n}`,roundNo:1,groupNo:null,teamAId:'a',teamBId:`b${n}`,scoreA:null,scoreB:null,endScores:null,matchNo:n,courtNo:1,scheduledAt:null,exactTime:true,conditional:false,status:'pending',actualStartedAt:null,...patch};
}
let snapshot: {revision:number;stages:StageRecord[];matches:ScoredMatchRecord[];placementSeedsByStage:import('./forfeit-core').ForfeitContext['placementSeedsByStage'];withdrawals:{teamId:string;withdrawnAt:string}[]};
beforeEach(()=>{
 vi.resetAllMocks();
 snapshot={revision:1,stages:[stage],matches:[match(1),match(2),match(3,{status:'playing',scoreA:3,scoreB:4}),match(4,{status:'done',scoreA:13,scoreB:4})],placementSeedsByStage:new Map(),withdrawals:[{teamId:'a',withdrawnAt:'2026-11-01T00:00:00Z'}]};
 mocks.listTeamWithdrawals.mockImplementation(async()=>snapshot.withdrawals);
 mocks.loadWithdrawalSnapshot.mockImplementation(async()=>structuredClone(snapshot));
 mocks.commit.mockImplementation(async(_id,_rev,expected,next)=>{snapshot.matches=snapshot.matches.map(m=>m.id===expected.id?{...m,...next}:m);snapshot.revision++;return {ok:true,code:'applied'};});
});
it('round robin withdraw overwrites playing and leaves done byte-for-byte',async()=>{
 const done=structuredClone(snapshot.matches[3]);
 expect(await sweepWithdrawnForfeits('t','a')).toEqual({applied:3,skipped:[],remaining:0});
 expect(snapshot.matches.slice(0,3).map(m=>[m.scoreA,m.scoreB,m.status])).toEqual([[0,13,'done'],[0,13,'done'],[0,13,'done']]);
 expect(snapshot.matches[3]).toEqual(done);
});
it('after-write preserves reopened playing scores',async()=>{
 await sweepAfterWrite('t');expect(mocks.commit).toHaveBeenCalledTimes(2);expect(snapshot.matches[2].status).toBe('playing');
});
it('no withdrawals means no tournament reads or writes',async()=>{
 snapshot.withdrawals=[];expect(await sweepWithdrawnForfeits('t','a')).toEqual({applied:0,skipped:[],remaining:0});expect(mocks.loadWithdrawalSnapshot).not.toHaveBeenCalled();expect(mocks.commit).not.toHaveBeenCalled();
});
it.each(['stale_target','stale_revision'])('retries %s once then proceeds',async(code)=>{
 mocks.commit.mockResolvedValueOnce({ok:false,code});expect((await sweepWithdrawnForfeits('t','a')).applied).toBe(3);expect(mocks.commit).toHaveBeenCalledTimes(4);
});
it('skips errors and continues other matches',async()=>{
 mocks.commit.mockResolvedValueOnce({ok:false,code:'blocked_dependency'});
 expect(await sweepWithdrawnForfeits('t','a')).toEqual({applied:2,skipped:[{matchNo:1,error:'blocked_dependency'}],remaining:1});expect(mocks.commit).toHaveBeenCalledTimes(3);
});
it('persistent stale retries exactly once',async()=>{
 mocks.commit.mockResolvedValue({ok:false,code:'stale_target'});const result=await sweepWithdrawnForfeits('t','a');expect(result.skipped).toHaveLength(3);expect(mocks.commit).toHaveBeenCalledTimes(6);
});
it('later withdrawal wins; equal timestamps favour team a',()=>{
 snapshot.stages=[{...stage,config:{...stage.config,forfeitWinScore:7}}];
 snapshot.matches=[match(1,{teamBId:'b'})];
 snapshot.withdrawals.push({teamId:'b',withdrawnAt:'2026-11-02T00:00:00Z'});
 expect(withdrawalCandidates(snapshot,snapshot.withdrawals,true)[0])
  .toMatchObject({side:'a',next:{scoreA:0,scoreB:7}});
 snapshot.withdrawals[1].withdrawnAt=snapshot.withdrawals[0].withdrawnAt;
 expect(withdrawalCandidates(snapshot,snapshot.withdrawals,true)[0])
  .toMatchObject({side:'b',next:{scoreA:7,scoreB:0}});
});
it.each([undefined, 3])('sweeps both scores when a withdrawn team gets an opponent later (%s)', async (forfeitLoseScore) => {
 snapshot.stages = [{ ...stage, config: { ...stage.config, forfeitWinScore: 7, ...(forfeitLoseScore === undefined ? {} : { forfeitLoseScore }) } }];
 snapshot.matches = [match(1, { teamAId: null, teamBId: 'a' })];
 expect((await sweepWithdrawnForfeits('t')).applied).toBe(0);
 snapshot.matches[0] = { ...snapshot.matches[0], teamAId: 'opponent' };
 expect((await sweepWithdrawnForfeits('t')).applied).toBe(1);
 expect(snapshot.matches[0]).toMatchObject({ scoreA: 7, scoreB: forfeitLoseScore ?? 0, status: 'done' });
});
it('hard cap is 64 and reports remaining',async()=>{
 snapshot.matches=Array.from({length:80},(_,i)=>match(i+1));const result=await sweepWithdrawnForfeits('t','a');expect(result).toEqual({applied:64,skipped:[],remaining:16});expect(mocks.commit).toHaveBeenCalledTimes(64);
}, 30_000);
it('stops if reinstated between transactions; prior results remain',async()=>{
 const commit=mocks.commit.getMockImplementation()!;
 mocks.commit.mockImplementationOnce(async(...args)=>{const r=await commit(...args);snapshot.withdrawals=[];return r;});
 expect((await sweepWithdrawnForfeits('t','a')).applied).toBe(1);const done=structuredClone(snapshot.matches[0]);await sweepAfterWrite('t');expect(snapshot.matches[0]).toEqual(done);expect(snapshot.matches[1].status).toBe('pending');
});
it('after-write swallows loader exceptions',async()=>{
 mocks.listTeamWithdrawals.mockRejectedValue(new Error('offline'));await expect(sweepAfterWrite('t')).resolves.toBeUndefined();
});
it('candidate-count plus eight bounds a graph that keeps producing work',async()=>{
 snapshot.matches=[match(1)];
 mocks.commit.mockImplementation(async()=>{snapshot.matches=[match(snapshot.revision+1)];snapshot.revision++;return {ok:true,code:'applied'};});
 expect(await sweepWithdrawnForfeits('t','a')).toEqual({applied:9,skipped:[],remaining:1});
});
it('a thrown commit skips that match and continues',async()=>{
 mocks.commit.mockRejectedValueOnce(new Error('offline'));
 expect(await sweepWithdrawnForfeits('t','a')).toEqual({applied:2,skipped:[{matchNo:1,error:'unknown'}],remaining:1});
});
it('preserves microsecond order of two withdrawals',()=>{
 snapshot.matches=[match(1,{teamBId:'b'})];
 snapshot.withdrawals=[{teamId:'a',withdrawnAt:'2026-11-01T00:00:00.000001Z'},{teamId:'b',withdrawnAt:'2026-11-01T00:00:00.000002Z'}];
 expect(withdrawalCandidates(snapshot,snapshot.withdrawals,true)[0].side).toBe('a');
});

it('rollbackBoardScore pending cascade is swept; unrelated playing remains',async()=>{
 const {rollbackBoardScore}=await import('@/app/(board)/board/[id]/actions');
 snapshot.matches=[match(1,{status:'playing',scoreA:2,scoreB:3}),match(2,{status:'playing',scoreA:4,scoreB:5}),match(3,{teamAId:'other'})];
 mocks.rollback.mockImplementation(async()=>{snapshot.matches[0]={...snapshot.matches[0],status:'pending',scoreA:null,scoreB:null};return {ok:true,code:'applied',revision:2,voidedCount:1,updatedMatchCount:1};});
 const target=snapshot.matches[0];
 const result=await rollbackBoardScore('t',{...target,tournamentId:'t',divisionId:'d',teamAId:'a',teamBId:'b1',actualStartedAt:null},{scoreA:13,scoreB:0,status:'done',endScores:null},{preview:false,expectedRevision:1,confirm:[]});
 expect(result.code).toBe('applied');expect(snapshot.matches[0].status).toBe('done');expect([snapshot.matches[0].scoreA,snapshot.matches[0].scoreB]).toEqual([0,13]);
 expect(snapshot.matches[1].status).toBe('playing');expect(snapshot.matches[2].status).toBe('pending');expect(mocks.commit).toHaveBeenCalledTimes(1);
});

it.each([
 {opponentWins:[true,true,false],count:2},
 {opponentWins:[true,true,true],count:3},
 {opponentWins:[true,undefined,false],count:2},
])('withdrawTeam logs $count opponent wins for preview $opponentWins',async({opponentWins,count})=>{
 const {withdrawTeam}=await import('@/app/(board)/board/[id]/actions');
 const tournamentId='00000000-0000-4000-8000-000000000003';
 const teamId='00000000-0000-4000-8000-000000000001';
 mocks.preview.mockResolvedValue({revision:1,matches:opponentWins.map((opponentWins,index)=>({matchNo:index+1,opponent:'opponent',forfeitWinScore:13,side:'a',opponentWins}))});
 mocks.writeWithdrawal.mockResolvedValue({ok:true,code:'applied'});
 snapshot.withdrawals=[];
 expect(await withdrawTeam(tournamentId,teamId,1)).toMatchObject({ok:true});
 expect(mocks.writeWithdrawal).toHaveBeenCalledExactlyOnceWith(tournamentId,teamId,1,count);
});

it('withdrawing B preserves reopened A playing; preview count equals actual writes and log count',async()=>{
 const {withdrawTeam}=await import('@/app/(board)/board/[id]/actions');
 const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002';
 const tournamentId='00000000-0000-4000-8000-000000000003';
 snapshot.withdrawals=[];
 snapshot.matches=[match(1,{teamAId:a}),match(2,{teamAId:b,status:'playing',scoreA:2,scoreB:3}),match(3,{teamAId:a,teamBId:b,status:'playing'}),match(4,{teamAId:a})];
 mocks.preview.mockImplementation(async(_id,teamId)=>({revision:snapshot.revision,matches:withdrawalCandidates(snapshot,[...snapshot.withdrawals,{teamId,withdrawnAt:'2026-11-02T00:00:00Z'}],true).filter(({match})=>match.teamAId===teamId||match.teamBId===teamId).map(({match})=>({matchNo:match.matchNo,opponent:'opponent',forfeitWinScore:13,side:'a'}))}));
 mocks.writeWithdrawal.mockImplementation(async(_id,teamId)=>{snapshot.withdrawals.push({teamId,withdrawnAt:teamId===a?'2026-11-01T00:00:00Z':'2026-11-02T00:00:00Z'});snapshot.revision++;return {ok:true,code:'applied'};});
 expect((await withdrawTeam(tournamentId,a,snapshot.revision)).ok).toBe(true);
 expect(snapshot.matches[0].status).toBe('done');
 snapshot.matches[0]={...snapshot.matches[0],status:'playing'};
 snapshot.matches[2]={...snapshot.matches[2],status:'playing'};
 mocks.commit.mockClear();mocks.writeWithdrawal.mockClear();
 const result=await withdrawTeam(tournamentId,b,snapshot.revision);
 expect(result).toMatchObject({ok:true,sweep:{applied:2,skipped:[],remaining:0}});
 expect(snapshot.matches[0].status).toBe('playing');
 expect(mocks.commit.mock.calls.map(call=>call[2].id)).toEqual(['m2','m3']);
 expect(snapshot.matches[1]).toMatchObject({status:'done',scoreA:0,scoreB:13});
 expect(snapshot.matches[2]).toMatchObject({status:'done',scoreA:0,scoreB:13});
 expect(mocks.writeWithdrawal).toHaveBeenCalledExactlyOnceWith(tournamentId,b,5,2);
 expect(mocks.commit).toHaveBeenCalledTimes(2);
});

it('B withdrawal still sweeps A pending matches and newly scheduled pending matches',async()=>{
 snapshot.withdrawals.push({teamId:'b',withdrawnAt:'2026-11-02T00:00:00Z'});
 snapshot.matches=[match(1,{status:'playing'}),match(2,{teamAId:'b',status:'playing'}),match(3)];
 const commit=mocks.commit.getMockImplementation()!;
 mocks.commit.mockImplementationOnce(async(...args)=>{const result=await commit(...args);snapshot.matches.push(match(4));return result;});
 expect(await sweepWithdrawnForfeits('t','b')).toEqual({applied:3,skipped:[],remaining:0});
 expect(mocks.commit.mock.calls.map(call=>call[2].id)).toEqual(['m2','m3','m4']);
 expect(snapshot.matches[0].status).toBe('playing');
});

it('sweeps all 12 pending matches for one withdrawn team in one call', async () => {
  snapshot.matches = Array.from({ length: 12 }, (_, i) => match(i + 1));

  expect(await sweepWithdrawnForfeits('t', 'a')).toEqual({ applied: 12, skipped: [], remaining: 0 });
  expect(mocks.commit).toHaveBeenCalledTimes(12);
  expect(mocks.loadWithdrawalSnapshot).toHaveBeenCalledTimes(13);
  expect(snapshot.matches).toHaveLength(12);
  for (const record of snapshot.matches) {
    expect(record).toMatchObject({ status: 'done', scoreA: 0, scoreB: 13 });
  }
}, 5_000);
