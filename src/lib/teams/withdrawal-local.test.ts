/** Opt-in LOCAL ONLY integration. HTTP embeds use runtime local credentials; each RPC is a real
 * authenticated DB transaction through tmp-s11/sql.sh. Own UUID fixtures only. */
import { expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { appendFileSync,writeFileSync } from 'node:fs';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { createHmac, randomUUID } from 'node:crypto';
vi.mock('server-only',()=>({}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}));
const local = vi.hoisted(()=>({client:null as unknown,owner:''}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>local.client}));
vi.mock('@/lib/supabase/auth',()=>({requireUser:async()=>({id:local.owner})}));
import { generateTournamentSchedule } from '@/lib/stages/generate';
import { drawStageSnapshot } from '@/lib/stages/setup-draw';
import { matchRef } from '@/lib/stages/schedule';
import { defaultStageConfig } from '@/lib/stages/config';
import { fixtureSchedule } from '@/lib/divisions/fixtures';
import { listScoredMatches,listStages,readScheduleRevision,correctMatchScoreAtomicallyV2 } from '@/lib/stages/repository';
import { prepareForfeit } from './forfeit-core';
import { loadWithdrawalSnapshot,previewWithdrawal,writeWithdrawal } from './withdrawal';
import { sweepAfterWrite,sweepWithdrawnForfeits } from './withdrawal-sweep';
import { drawSwissRound } from '@/app/(app)/t/[id]/stages/actions';
import { advanceToNextStage } from '@/app/(app)/t/[id]/standings/actions';
import { saveScore } from '@/app/(app)/t/[id]/scoring/actions';
import { planPropagation } from '@/lib/stages/propagate';
import type { StageRecord } from '@/lib/stages/types';
import { NEW_SWISS_TIEBREAK_RULE, type StageFormat } from '@/lib/engine';
const q=(x:unknown):string=>x===null || x===undefined?'null':typeof x==='number'||typeof x==='boolean'?String(x):`'${String(typeof x==='object'?JSON.stringify(x):x).replaceAll("'","''")}'`;
function sql(statement:string,owner?:string) {
 const prefix=owner?`begin; select set_config('request.jwt.claim.sub',${q(owner)},true); set local role authenticated;`:'';
 const out=execFileSync('bash',['tmp-s11/sql.sh'],{input:prefix+statement+(owner?';commit;':''),encoding:'utf8',timeout:20000});
 return out.trim().split('\n').filter(s=>s.startsWith('{')||s.startsWith('[')).map(s=>JSON.parse(s)).at(-1);
}
function insert(table:string,rows:Record<string,unknown>[]) {
 for(const row of rows) sql(`insert into public.${table}(${Object.keys(row).join(',')}) values(${Object.values(row).map(q).join(',')})`);
}
function client() {
 const status = JSON.parse(execFileSync('npx',['--no-install','supabase','status','-o','json'],{encoding:'utf8',timeout:20000,stdio:['ignore','pipe','pipe']}));
 const encode = (value:unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
 const unsigned = `${encode({alg:'HS256',typ:'JWT'})}.${encode({role:'authenticated',sub:local.owner,exp:Math.floor(Date.now()/1000)+600})}`;
 const token = `${unsigned}.${createHmac('sha256',status.JWT_SECRET).update(unsigned).digest('base64url')}`;
 const http = createSupabaseClient('http://127.0.0.1:54321',status.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:`Bearer ${token}`}}});
 return {
  rpc:async(name:string,args:Record<string,unknown>)=>{
   try {return {data:sql(`select public.${name}(${Object.entries(args).map(([k,v])=>`${k}=>${q(v)}`).join(',')})`,local.owner),error:null};}
   catch(e){throw e;}
  },
  from:(table:string)=>{
   const filters:string[]=[];let cols='';let one=false;let range='';const order:string[]=[];
   const builder={
    select:(c:string)=>{cols=c;return builder;},eq:(k:string,v:unknown)=>{filters.push(`${k}=${q(v)}`);return builder;},
    in:(k:string,v:unknown[])=>{filters.push(`${k} in (${v.map(q).join(',')})`);return builder;},
    order:(k:string,opts?:{ascending?:boolean})=>{order.push(`${k} ${opts?.ascending===false?'desc':'asc'}`);return builder;},
    range:(a:number,b:number)=>{range=`limit ${b-a+1} offset ${a}`;return builder;},
    maybeSingle:()=>{one=true;return builder;},limit:(n:number)=>{range=`limit ${n}`;return builder;},
    then:(resolve:(r:unknown)=>unknown,reject?:(e:unknown)=>unknown)=>{
     try {
     const rows=sql(`select coalesce(jsonb_agg(to_jsonb(r)),'[]') from (select * from public.${table}${filters.length?' where '+filters.join(' and '):''}${order.length?' order by '+order.join(','):''} ${range}) r`,local.owner);
     return Promise.resolve(resolve({data:one?rows[0]??null:rows,error:null}));
     } catch(e){console.error('local adapter',table,cols,e);return reject?reject(e):Promise.reject(e);}
    },
   };return { ...builder, select:(c:string):unknown=>{
    if (!c.includes('(')) return builder.select(c);
    // Runtime column strings are parsed by PostgREST, not the TS select parser.
    const query: {select:(columns:string)=>unknown} = http.from(table);
    return query.select(c);
   } };
  },
 };
}
it.skipIf(process.env.S11_LOCAL_INTEGRATION!=='1')('§5.5 local real RPC: RR, DE, Swiss 8/7, SE advancement',async()=>{
 writeFileSync('tmp-s11/integration-matches.jsonl','');local.owner=randomUUID();local.client=client();
 sql(`insert into auth.users(id,email) values(${q(local.owner)},${q(`s11-${local.owner}@example.test`)})`);
 const tournaments:string[]=[];
 try {
  for(const [format,count,cross] of [['round_robin',4,false],['double_elim',4,false],['swiss',8,false],['swiss',7,false],['single_elim',4,true]] as const){
   const id=randomUUID(),divisionId=randomUUID(),dayId=randomUUID();tournaments.push(id);
   const resources=fixtureSchedule({courtCount:4,dayStartMinute:480,dayEndMinute:1440});
   resources.days[0].id=dayId;resources.days[0].date='2026-12-15';resources.divisions[0].id=divisionId;resources.divisions[0].dayWindows[0].eventDayId=dayId;
   const roster=Array.from({length:count},(_,i)=>({id:randomUUID(),name:`T${i+1}`,org:null,seed:i+1}));
   const stage=(format:StageFormat,n:number):StageRecord=>({id:randomUUID(),divisionId,stageOrder:n,name:`Stage ${n}`,format,status:'active',config:{
    ...defaultStageConfig(format), pointsToWin:13, advanceCount:cross&&n===1?4:null,
    ...(format==='swiss'?{roundCount:3,tiebreakRule:NEW_SWISS_TIEBREAK_RULE}:{}),
    ...(format==='round_robin'?{tiebreakRule:'h2h-ratio-v1' as const}:{}),
    ...(format==='single_elim'?{placementScope:4 as const}:{}),
    ...(format==='double_elim'?{grandFinal:'reset' as const}:{}),
   }});
   const stages=[stage(format,1),...(cross?[stage('single_elim',2)]:[])];
   const generated=generateTournamentSchedule({tournamentId:id,resources,drawSnapshots: Object.fromEntries(stages.flatMap((s,i)=>{ const snap=i===0?drawStageSnapshot(s,roster,()=>0.5):null; return snap?[[s.id,snap]]:[]; })),divisions:[{division:resources.divisions[0],stages,roster}]});
   if(!generated.ok)throw new Error(generated.error);
   insert('tournaments',[{id,owner_id:local.owner,name:`S11 ${format} ${count}`,public_slug:`s11-${id}`}]);
   insert('divisions',[{id:divisionId,tournament_id:id,name:'Open',division_order:1}]);
   insert('event_days',[{id:dayId,tournament_id:id,day_date:'2026-12-15',day_order:1,start_minute:480,end_minute:1440,breaks:[]}]);
   insert('division_days',[{tournament_id:id,division_id:divisionId,event_day_id:dayId}]);
   for(let c=1;c<=4;c++){const courtId=randomUUID();insert('courts',[{id:courtId,tournament_id:id,court_no:c}]);insert('division_courts',[{tournament_id:id,division_id:divisionId,court_id:courtId,court_no:c}]);}
   insert('stages',stages.map(s=>({id:s.id,tournament_id:id,division_id:divisionId,stage_order:s.stageOrder,name:s.name,format:s.format,config:s.config})));
   insert('teams',roster.map((t,i)=>({id:t.id,tournament_id:id,division_id:divisionId,name:t.name,seed:t.seed,team_no:i+1})));
   for(const s of generated.stages){insert('stage_entries',s.entryRows);insert('matches',s.rows);}
   sql(`begin;set local session_replication_role=replica;update public.tournaments set published_at=now(),is_public=true where id=${q(id)};commit;`);
   const withdrawn=roster[cross?3:0].id;
   const preview=await previewWithdrawal(id,withdrawn);
   expect((await writeWithdrawal(id,withdrawn,preview.revision,preview.matches.length)).ok).toBe(true);
   expect((await sweepWithdrawnForfeits(id,withdrawn)).skipped).toEqual([]);
   let advanced=false;let draws=0;
   for(let i=0;i<100;i++){
    const snapshot=await loadWithdrawalSnapshot(id);
    const voided=new Set(planPropagation(snapshot.stages,snapshot.matches,snapshot.placementSeedsByStage).voided);
    const next=snapshot.matches.find(m=>!voided.has(matchRef(m.stageId,m.matchKey))&&prepareForfeit(snapshot,m,snapshot.stages.find(s=>s.id===m.stageId)!,'b').ok);
    if(next){
     const result=await correctMatchScoreAtomicallyV2(id,snapshot.revision,{...next,teamAId:next.teamAId!,teamBId:next.teamBId!,tournamentId:id,divisionId,actualStartedAt:next.actualStartedAt??null},{scoreA:13,scoreB:1,endScores:null,status:'done'});
     expect(result.ok).toBe(true);await sweepAfterWrite(id);continue;
    }
    if(format==='swiss'&&draws<2){
     const form=new FormData();form.set('tournamentId',id);form.set('divisionId',divisionId);form.set('stageId',stages[0].id);
     const beforeCount=snapshot.matches.length;
     const result=await drawSwissRound({error:null,savedAt:null},form);expect(result.error).toBeNull();draws++;
     const after=await listScoredMatches(id);const round=draws+1;
     const roundMatches=after.filter(m=>m.roundNo===round);
     const activeCount=count-1;
     expect(roundMatches.every(m=>m.teamAId!==withdrawn&&m.teamBId!==withdrawn)).toBe(true);
     expect(roundMatches.filter(m=>m.teamAId&&m.teamBId)).toHaveLength(Math.floor(activeCount/2));
     expect(roundMatches.filter(m=>(m.teamAId===null)!==(m.teamBId===null))).toHaveLength(activeCount%2);
     expect(after.length).toBe(beforeCount-Math.floor(count/2)+Math.ceil(activeCount/2));
     continue;
    }
    if(cross&&!advanced){
     const form=new FormData();form.set('tournamentId',id);form.set('divisionId',divisionId);form.set('stageId',stages[0].id);
     const result=await advanceToNextStage({error:null,savedAt:null,advanced:0},form);expect(result.error).toBeNull();advanced=true;continue;
    }
    break;
   }
   // Reopening while withdrawn is an explicit organizer choice: after-write
   // must leave playing alone, including an immediate second sweep.
   if(format==='round_robin') {
    const done=(await listScoredMatches(id)).find(m=>m.teamAId===withdrawn||m.teamBId===withdrawn)!;
    const form=new FormData();
    for(const [k,v] of Object.entries({tournamentId:id,matchId:done.id,expectedRevision:String(await readScheduleRevision(id)),expectedStageId:done.stageId,expectedMatchKey:done.matchKey,expectedTeamAId:done.teamAId!,expectedTeamBId:done.teamBId!,expectedScoreA:String(done.scoreA),expectedScoreB:String(done.scoreB),expectedStatus:done.status,expectedEndScores:JSON.stringify(null),expectedStartedAt:done.actualStartedAt??'',intent:'reopen'}))form.set(k,v);
    expect((await saveScore({error:null,savedAt:null},form)).error).toBeNull();
    await sweepAfterWrite(id);
    const reopened=(await listScoredMatches(id)).find(m=>m.id===done.id)!;
    expect(reopened.status).toBe('playing');expect([reopened.scoreA,reopened.scoreB]).toEqual([done.scoreA,done.scoreB]);
    // A direct withdraw sweep includes playing, restoring the completed fixture.
    expect((await sweepWithdrawnForfeits(id,withdrawn)).applied).toBe(1);
   }
   const final=await listScoredMatches(id);const loadedStages=await listStages(id);
   const snapshot=await loadWithdrawalSnapshot(id);const voided=new Set(planPropagation(loadedStages,final,snapshot.placementSeedsByStage).voided);
   const playable=final.filter(m=>m.teamAId&&m.teamBId&&!voided.has(matchRef(m.stageId,m.matchKey)));
   expect(playable.every(m=>m.status==='done')).toBe(true);
   if(format==='swiss')expect(final.filter(m=>m.roundNo>1).every(m=>m.teamAId!==withdrawn&&m.teamBId!==withdrawn)).toBe(true);
   for(const m of playable.filter(m=>m.teamAId===withdrawn||m.teamBId===withdrawn)) expect([m.scoreA,m.scoreB]).toEqual(m.teamAId===withdrawn?[0,13]:[13,0]);
   if(format==='swiss')expect(draws).toBe(2);if(cross)expect(advanced).toBe(true);
   appendFileSync('tmp-s11/integration-matches.jsonl',JSON.stringify({format,count,cross,revision:await readScheduleRevision(id),matches:final.map(m=>({key:m.matchKey,status:m.status,score:[m.scoreA,m.scoreB],withdrawn:m.teamAId===withdrawn||m.teamBId===withdrawn,voided:voided.has(matchRef(m.stageId,m.matchKey)),teamA:m.teamAId,teamB:m.teamBId}))})+'\n');
  }
 }finally{
  for(const id of tournaments)sql(`begin;set local session_replication_role=replica;update public.tournaments set published_at=null,is_public=false where id=${q(id)} and owner_id=${q(local.owner)};set local session_replication_role=origin;delete from public.tournaments where id=${q(id)} and owner_id=${q(local.owner)};commit;`);
  sql(`delete from auth.users where id=${q(local.owner)}`);
 }
},600000);
