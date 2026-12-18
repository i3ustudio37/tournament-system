vi.mock('@/lib/stages/group-confirmation-guard', () => ({ rollbackConfirmationGuard: vi.fn(async () => null) }));
import {expect,it,vi} from 'vitest';
const m=vi.hoisted(()=>({sweep:vi.fn(),rollback:vi.fn(),auth:vi.fn()}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}));
vi.mock('@/lib/supabase/auth',()=>({requireUser:async()=>({id:'owner'})}));
vi.mock('@/lib/teams/withdrawal-sweep',()=>({sweepAfterWrite:m.sweep}));
vi.mock('@/lib/stages/repository',()=>({rollbackCorrectMatchScore:m.rollback}));
vi.mock('@/lib/calls/repository',()=>({}));
vi.mock('@/lib/teams/repository',()=>({}));
import {rollbackBoardScore} from '@/app/(board)/board/[id]/actions';
it('S11 rollback applied only triggers once; preserves response object',async()=>{
 const expected={id:'m',tournamentId:'t',divisionId:'d',stageId:'s',matchKey:'k',teamAId:'a',teamBId:'b',scoreA:13,scoreB:1,endScores:null,status:'done' as const,actualStartedAt:null};
 const next={scoreA:13,scoreB:2,endScores:null,status:'done' as const};
 for(const response of [{ok:true,code:'applied'},{ok:true,code:'preview'},{ok:false,code:'stale_revision'}]){
  m.sweep.mockClear();m.rollback.mockResolvedValue(response);
  const result=await rollbackBoardScore('t',expected,next,{preview:false,expectedRevision:1,confirm:[]});
  expect(result).toBe(response);expect(m.sweep).toHaveBeenCalledTimes(response.code==='applied'?1:0);
 }
});
