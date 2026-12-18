vi.mock('@/lib/stages/group-confirmation-guard', () => ({ scoreConfirmationGuard: vi.fn(async () => null) }));
import { beforeEach, describe, expect, it, vi } from 'vitest';

const scoringMocks = vi.hoisted(() => ({
  requireUser:vi.fn(), detail:vi.fn(), teams:vi.fn(), stages:vi.fn(), matches:vi.fn(), schedule:vi.fn(),
  stageEntries:vi.fn(),
  revision:vi.fn(), snapshot:vi.fn(), correct:vi.fn(), revalidatePath:vi.fn(), plan:vi.fn(), blockMessage:vi.fn(),
}));
vi.mock('next/cache',()=>({revalidatePath:scoringMocks.revalidatePath}));
vi.mock('next/navigation',()=>({notFound:()=>{throw new Error('notFound');},useRouter:()=>({refresh:vi.fn()})}));
vi.mock('@/lib/supabase/auth',()=>({requireUser:scoringMocks.requireUser}));
vi.mock('@/lib/organizer-flow-data',()=>({
  loadTournamentRenderSnapshot:scoringMocks.snapshot,
}));
vi.mock('@/lib/teams/repository',()=>({getTournamentDetail:scoringMocks.detail,listTeams:scoringMocks.teams}));
vi.mock('@/lib/stages/repository',()=>({
  readScheduleRevision:scoringMocks.revision,listStages:scoringMocks.stages,
  listScoredMatches:scoringMocks.matches,listStageEntries:scoringMocks.stageEntries,
  correctMatchScoreAtomicallyV2:scoringMocks.correct,
}));
vi.mock('@/lib/divisions/repository',()=>({readEventSchedule:scoringMocks.schedule}));
vi.mock('@/lib/stages/propagate',()=>({
  placementSeedsForStageData:vi.fn(()=>new Map()),
  planPropagation:scoringMocks.plan,propagationBlockMessage:scoringMocks.blockMessage,
}));
vi.mock('@/app/(app)/t/[id]/scoring/MatchScoreCard',()=>({
  MatchScoreCard:()=> 'SCORE_CARD_SENTINEL',
}));

import type { StageConfig } from '@/lib/engine';
import { defaultStageConfig } from './config';
import {
  buildScoreRows,
  parseDivisionFocus,
  parseScoringSelection,
  scoreMatchAnchor,
  scoringHref,
  sectionScoreRows,
} from '@/app/(app)/t/[id]/scoring/model';
import { saveScore } from '@/app/(app)/t/[id]/scoring/actions';
import { RANK_CONFIRM_COPY } from '@/lib/board/rank-confirm';
import type { ScoredMatchRecord } from './results';
import type { StageRecord } from './types';

const CONFIG: StageConfig = {
  format: 'round_robin',
  pointsToWin: 13,
  time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
};

const DIVISIONS = [
  { id: 'division-a', divisionOrder: 1, name: '公開組' },
  { id: 'division-b', divisionOrder: 2, name: '女子組' },
] as const;

function stage(
  id: string,
  divisionId: string,
  stageOrder = 1,
  config: StageConfig = CONFIG,
): StageRecord {
  return {
    id,
    divisionId,
    stageOrder,
    name: `${id} 階段`,
    format: config.format,
    config,
    status: 'active',
  };
}

function groupedDoubleElimStage(id: string, divisionId: string, stageOrder = 1): StageRecord {
  const config = defaultStageConfig('group_double_elim');

  return {
    id,
    divisionId,
    stageOrder,
    name: `${id} 階段`,
    format: config.format,
    config,
    status: 'active',
  };
}

function match(
  id: string,
  stageId: string,
  scheduledAt: string,
  teamAId: string,
  teamBId: string,
): ScoredMatchRecord {
  return {
    id,
    stageId,
    matchKey: `rr:r1:${id}`,
    roundNo: 1,
    groupNo: null,
    teamAId,
    teamBId,
    scoreA: null,
    scoreB: null,
    matchNo: 1,
    endScores: null,
    courtNo: 1,
    scheduledAt,
    exactTime: true,
    conditional: false,
    status: 'pending',
  };
}

function rows() {
  return buildScoreRows({
    stages: [stage('stage-a', 'division-a'), stage('stage-b', 'division-b')],
    matches: [
      match('match-b', 'stage-b', '2026-08-01T09:00:00+08:00', 'team-b1', 'team-b2'),
      match('match-a', 'stage-a', '2026-08-01T10:00:00+08:00', 'team-a1', 'team-a2'),
    ],
    divisions: DIVISIONS,
    teamNames: new Map([
      ['team-a1', '公開 A'],
      ['team-a2', '公開 B'],
      ['team-b1', '女子 A'],
      ['team-b2', '女子 B'],
    ]),
    eventDate: '2026-08-01',
    placeholders: new Map(),
    voided: new Set(),
  });
}

describe('scoring division selection', () => {
  it.each([
    [undefined, null],
    [['1'], null],
    ['0', null],
    ['01', null],
    ['1.0', null],
    ['not-a-number', null],
    ['999', null],
  ])('falls back to all divisions for malformed or unknown d=%j', (raw, expected) => {
    expect(parseDivisionFocus(raw, DIVISIONS)).toEqual(expected);
  });

  it('resolves only a canonical scalar order against trusted divisions', () => {
    expect(parseDivisionFocus('2', DIVISIONS)).toEqual(DIVISIONS[1]);
    expect(parseScoringSelection({ d: '2' }, DIVISIONS)).toEqual({
      division: DIVISIONS[1],
      divisionOrder: 2,
    });
  });

  it('builds all and focused hrefs without inventing a day selector', () => {
    expect(scoringHref('/t/tournament/schedule', null)).toBe('/t/tournament/schedule');
    expect(scoringHref('/t/tournament/schedule', 2)).toBe('/t/tournament/schedule?d=2');
  });

  it('builds a stable DOM anchor from the stage and match key', () => {
    expect(scoreMatchAnchor('stage-1', 'de:wb:r1:m2')).toBe(
      'match-stage-1-de-wb-r1-m2',
    );
  });
});

describe('buildScoreRows division metadata and selection', () => {
  it('carries raw scheduled and actual start timestamps, defaulting legacy starts to null', () => {
    const stored = { ...match('timed', 'stage-a', '2026-08-01T10:00:00+08:00', 'a', 'b'),
      actualStartedAt: '2026-08-01T02:05:00.123456+00:00', status: 'playing' as const };
    const built = buildScoreRows({ stages: [stage('stage-a', 'division-a')], matches: [stored,
      { ...stored, id: 'legacy', exactTime: false, actualStartedAt: undefined }],
      teamNames: new Map(), eventDate: '2026-08-01', placeholders: new Map(), voided: new Set() });
    expect(built[0]).toMatchObject({ scheduledAt: stored.scheduledAt, exactTime: true,
      actualStartedAt: stored.actualStartedAt });
    expect(built[1]).toMatchObject({ exactTime: false, actualStartedAt: null });
  });
  it('keeps unfilled Swiss reservation slots out of the scoring queue', () => {
    const swiss = stage('swiss-stage', 'division-a', 1, defaultStageConfig('swiss'));
    const opening = {
      ...match('swiss-r1', swiss.id, '2026-08-01T09:00:00+08:00', 'team-a1', 'team-a2'),
      matchKey: 'swiss:r1:m1',
    };
    const reservation = {
      ...match('swiss-r2', swiss.id, '2026-08-01T09:30:00+08:00', 'team-a1', 'team-a2'),
      matchKey: 'swiss:r2:m1',
      roundNo: 2,
      teamAId: null,
      teamBId: null,
      matchNo: 9,
    };
    const built = buildScoreRows({
      stages: [swiss],
      matches: [opening, reservation],
      teamNames: new Map(),
      divisions: DIVISIONS,
      eventDate: '2026-08-01',
      placeholders: new Map(),
      voided: new Set(),
    });

    expect(built.map((row) => row.matchKey)).toEqual(['swiss:r1:m1']);
  });

  it('uses grouped double-elimination key descriptions while retaining round-robin labels', () => {
    const firstStage = stage('first-groups', 'division-a', 1, {
      ...defaultStageConfig('round_robin'),
      groupCount: 4,
      advanceCount: 4,
    });
    const grouped = groupedDoubleElimStage('grouped', 'division-a', 2);
    const groupedMatches: ScoredMatchRecord[] = [
      {
        ...match('upper', grouped.id, '2026-08-01T10:00:00+08:00', 'team-a1', 'team-a2'),
        matchKey: 'gde:g1:wb:r1:m1',
        groupNo: 1,
      },
      {
        ...match('lower', grouped.id, '2026-08-01T10:30:00+08:00', 'team-a1', 'team-a2'),
        matchKey: 'gde:g1:lb:r2:m1',
        groupNo: 1,
        roundNo: 2,
      },
      {
        ...match('placement', grouped.id, '2026-08-01T11:00:00+08:00', 'team-a1', 'team-a2'),
        matchKey: 'gde:g1:pl:p3-4',
        groupNo: 1,
      },
      {
        ...match('upper-group-2', grouped.id, '2026-08-01T11:30:00+08:00', 'team-b1', 'team-b2'),
        matchKey: 'gde:g2:wb:r1:m1',
        groupNo: 2,
        matchNo: 2,
      },
    ];
    const groupedRows = buildScoreRows({
      stages: [firstStage, grouped],
      matches: groupedMatches,
      teamNames: new Map(),
      eventDate: '2026-08-01',
      placeholders: new Map(),
      voided: new Set(),
    });

    const groupedLabels = [
      'E 組 勝部第 1 輪第 1 場',
      'E 組 敗部第 2 輪第 1 場',
      'E 組 3–4名賽',
      'F 組 勝部第 1 輪第 1 場',
    ];
    expect(groupedRows.map((row) => row.label)).toEqual(groupedLabels);
    expect(groupedRows.map((row) => row.fullLabel)).toEqual(
      groupedRows.map((row, index) => `場次 ${row.matchNo} · ${grouped.name} · ${groupedLabels[index]}`),
    );

    const legacyCases = [
      {
        format: 'round_robin',
        matchKey: 'rr:g1:r1:m1',
        groupNo: 1,
        label: 'A 組 · 第 1 輪',
      },
      {
        format: 'swiss',
        matchKey: 'swiss:r1:m2',
        groupNo: null,
        label: '第 1 輪 第 2 場',
      },
      {
        format: 'single_elim',
        matchKey: 'se:r1:m2',
        groupNo: null,
        label: '第 1 輪 第 2 場',
      },
      {
        format: 'double_elim',
        matchKey: 'de:wb:r1:m2',
        groupNo: null,
        label: '勝部 · 第 1 輪 第 2 場',
      },
    ] as const;

    for (const [index, fixture] of legacyCases.entries()) {
      const legacyStage = stage(
        `legacy-${fixture.format}`,
        'division-a',
        1,
        defaultStageConfig(fixture.format),
      );
      const legacyMatch = {
        ...match(
          `legacy-match-${index}`,
          legacyStage.id,
          '2026-08-01T10:00:00+08:00',
          'team-a1',
          'team-a2',
        ),
        matchKey: fixture.matchKey,
        groupNo: fixture.groupNo,
      };
      const legacyRows = buildScoreRows({
        stages: [legacyStage],
        matches: [legacyMatch],
        teamNames: new Map(),
        eventDate: '2026-08-01',
        placeholders: new Map(),
        voided: new Set(),
      });

      expect(legacyRows[0]?.label).toBe(fixture.label);
      expect(legacyRows[0]?.fullLabel).toBe(`場次 ${legacyRows[0]?.matchNo} · ${legacyStage.name} · ${fixture.label}`);
    }
  });

  it('keeps all divisions in one time-oriented sequence and labels trusted divisions', () => {
    const all = sectionScoreRows(rows()).ready;

    expect(all.map((row) => row.id)).toEqual(['match-b', 'match-a']);
    expect(all.map((row) => row.divisionLabel)).toEqual(['組別 2 · 女子組', '組別 1 · 公開組']);
  });

  it('can filter a completed model to one division without changing action data', () => {
    const selected = rows().filter((row) => row.divisionId === 'division-a');

    expect(selected.map((row) => row.id)).toEqual(['match-a']);
    expect(selected[0]).toMatchObject({
      id: 'match-a',
      divisionId: 'division-a',
      divisionOrder: 1,
      divisionName: '公開組',
    });
    expect(selected[0]).not.toHaveProperty('tournamentId');
  });

  it('preserves SQL null versus stored empty end arrays for exact CAS', () => {
    const nullMatch = match('null-ends', 'stage-a', '2026-08-01T10:00:00+08:00', 'team-a1', 'team-a2');
    const emptyMatch = { ...nullMatch, id: 'empty-ends', endScores: [] };
    const built = buildScoreRows({
      stages: [stage('stage-a', 'division-a')], matches: [nullMatch, emptyMatch],
      divisions: DIVISIONS, teamNames: new Map([['team-a1','A'],['team-a2','B']]),
      eventDate: '2026-08-01', placeholders: new Map(), voided: new Set(),
    });
    expect(built.map((row) => row.endScores)).toEqual([null, []]);
    expect(built[0]).toMatchObject({ matchKey: nullMatch.matchKey, teamAId: 'team-a1', teamBId: 'team-a2' });
  });

  it('carries preceding-stage result links into locked score rows', () => {
    const qualifying = { ...stage('qualifying', 'division-a', 1), name: '預賽' };
    const final = { ...stage('final', 'division-a', 2), name: '決賽', format: 'single_elim' as const };
    const prior = {
      ...match('prior', qualifying.id, '2026-08-01T09:00:00+08:00', 'team-a1', 'team-a2'),
      matchKey: 'rr:g1:r1:m1',
      groupNo: 1,
    };
    const target: ScoredMatchRecord = {
      ...prior,
      id: 'target',
      stageId: final.id,
      matchKey: 'se:r1:m1',
      groupNo: null,
      teamAId: null,
      teamBId: null,
    };
    const built = buildScoreRows({
      stages: [qualifying, final],
      matches: [prior, target],
      divisions: DIVISIONS,
      teamNames: new Map([['team-a1', 'A'], ['team-a2', 'B']]),
      eventDate: '2026-08-01',
      placeholders: new Map([
        [`${final.id}\u0000${target.matchKey}`, { a: '「預賽」第 1 名', b: '「預賽」第 2 名' }],
      ]),
      voided: new Set(),
    });

    expect(built.find((row) => row.id === target.id)?.availability).toMatchObject({
      kind: 'waiting',
      dependencies: [
        {
          stageId: qualifying.id,
          matchKey: prior.matchKey,
          label: '預賽 · A 組 · 第 1 輪 第 1 場',
        },
      ],
    });
  });
});

const AT_T='10000000-0000-4000-8000-000000000001', AT_D='20000000-0000-4000-8000-000000000001';
const AT_S='50000000-0000-4000-8000-000000000001', AT_M='70000000-0000-4000-8000-000000000001';
const AT_A='60000000-0000-4000-8000-000000000001', AT_B='60000000-0000-4000-8000-000000000002';
const atomicStage={id:AT_S,divisionId:AT_D,stageOrder:1,name:'決賽',format:'single_elim',status:'active',config:{format:'single_elim',pointsToWin:13,time:{mode:'timed',minutes:30,bufferMinutes:5}}};
const atomicMatch={id:AT_M,stageId:AT_S,matchKey:'se:r1:m1',roundNo:1,groupNo:null,teamAId:AT_A,teamBId:AT_B,scoreA:null,scoreB:null,endScores:null,courtNo:1,scheduledAt:'2026-08-30T01:00:00Z',exactTime:true,conditional:false,status:'pending'};

function atomicForm(): FormData {
  const data=new FormData();
  for(const [key,value] of Object.entries({tournamentId:AT_T,matchId:AT_M,expectedRevision:'7',expectedStageId:AT_S,
    expectedMatchKey:'se:r1:m1',expectedTeamAId:AT_A,expectedTeamBId:AT_B,expectedScoreA:'',expectedScoreB:'',
    expectedStatus:'pending',expectedEndScores:'null',expectedStartedAt:'',scoreA:'13',scoreB:'7',finish:'1'})) data.set(key,value);
  return data;
}

beforeEach(()=>{
  vi.clearAllMocks();
  scoringMocks.requireUser.mockResolvedValue({id:'user-1'});
  scoringMocks.detail.mockResolvedValue({id:AT_T,name:'賽事'});
  scoringMocks.teams.mockResolvedValue([{id:AT_A,name:'A'},{id:AT_B,name:'B'}]);
  scoringMocks.stageEntries.mockResolvedValue([]);
  scoringMocks.stages.mockResolvedValue([atomicStage]);
  scoringMocks.matches.mockResolvedValue([atomicMatch]);
  scoringMocks.schedule.mockResolvedValue({divisions:[{id:AT_D,divisionOrder:1,name:'公開'}],days:[{date:'2026-08-30'}],courts:[]});
  scoringMocks.revision.mockResolvedValue(7);
  scoringMocks.snapshot.mockImplementation(async()=>({
    tournament:await scoringMocks.detail(),
    revision:await scoringMocks.revision(),
    teams:await scoringMocks.teams(),
    stages:await scoringMocks.stages(),
    matches:await scoringMocks.matches(),
    schedule:await scoringMocks.schedule(),
  }));
  scoringMocks.correct.mockResolvedValue({ok:true,code:'applied',revision:8,updatedMatchCount:1});
  scoringMocks.plan.mockReturnValue({updates:[],blocked:[],voided:[]});
  scoringMocks.blockMessage.mockReturnValue('blocked detail');
});

describe('saveScore atomic entry point',()=>{
  it('names a database-confirmed started match in the next stage',async()=>{
    const nextStageId='50000000-0000-4000-8000-00000000f102';
    const nextMatchId='70000000-0000-4000-8000-00000000f102';
    scoringMocks.stages.mockResolvedValue([atomicStage,{...atomicStage,id:nextStageId,stageOrder:2,name:'下一階段'}]);
    scoringMocks.matches.mockResolvedValue([atomicMatch,{...atomicMatch,id:nextMatchId,stageId:nextStageId,status:'playing',actualStartedAt:'2026-10-25T00:00:00Z'}]);
    scoringMocks.correct.mockResolvedValue({ok:false,code:'blocked_dependency',blocked:[{stageId:nextStageId,matchKey:'se:r1:m1'}]});
    expect((await saveScore({error:null,savedAt:null},atomicForm())).error).toBe('blocked detail');
    expect(scoringMocks.blockMessage).toHaveBeenCalledWith([{stageId:nextStageId,matchId:nextMatchId,matchKey:'se:r1:m1',stageName:'下一階段',stageFormat:'single_elim'}]);
    expect(scoringMocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each(['unrecorded', 'other-division', 'later-stage'])('rejects a cross-stage blocker outside the observed transition: %s',async(kind)=>{
    const nextStageId='50000000-0000-4000-8000-00000000f102';
    scoringMocks.stages.mockResolvedValue([atomicStage,{...atomicStage,id:nextStageId,
      divisionId:kind==='other-division'?'another-division':AT_D,
      stageOrder:kind==='later-stage'?3:2,name:'下一階段'}]);
    scoringMocks.matches.mockResolvedValue([atomicMatch,{...atomicMatch,id:'next-match',stageId:nextStageId,
      status:kind==='unrecorded'?'pending':'playing',actualStartedAt:kind==='unrecorded'?null:'2026-10-25T00:00:00Z'}]);
    scoringMocks.correct.mockResolvedValue({ok:false,code:'blocked_dependency',blocked:[{stageId:nextStageId,matchKey:'se:r1:m1'}]});
    expect((await saveScore({error:null,savedAt:null},atomicForm())).error).toBe('這場比賽的資料已更新，請重新整理頁面後再試。');
    expect(scoringMocks.blockMessage).not.toHaveBeenCalled();
  });

  it('routes a rejected advancement correction to withdrawal and resubmission',async()=>{
    scoringMocks.correct.mockResolvedValue({ok:false,code:'advancement_tie'});
    expect((await saveScore({error:null,savedAt:null},atomicForm())).error).toBe(RANK_CONFIRM_COPY.fullUnwind);
    expect(scoringMocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('uses one RPC and revalidates only after applied',async()=>{
    const result=await saveScore({error:null,savedAt:null},atomicForm());
    expect(result.error).toBeNull();
    expect(scoringMocks.revision).toHaveBeenCalledTimes(2);
    expect(scoringMocks.correct).toHaveBeenCalledTimes(1);
    expect(scoringMocks.correct.mock.calls[0][2]).toMatchObject({stageId:AT_S,matchKey:'se:r1:m1',teamAId:AT_A,teamBId:AT_B,endScores:null});
    expect(scoringMocks.revalidatePath.mock.calls).toEqual([
      [`/t/${AT_T}/standings`], [`/t/${AT_T}/schedule`], [`/t/${AT_T}/bracket`],
    ]);
  });
  it('fails a mixed submit snapshot before RPC',async()=>{
    scoringMocks.revision.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
    expect((await saveScore({error:null,savedAt:null},atomicForm())).error).toContain('重新整理');
    expect(scoringMocks.correct).not.toHaveBeenCalled();
    expect(scoringMocks.revalidatePath).not.toHaveBeenCalled();
  });
  it('fails closed on pairing identity drift',async()=>{
    scoringMocks.matches.mockResolvedValue([{...atomicMatch,teamAId:AT_B,teamBId:AT_A}]);
    expect((await saveScore({error:null,savedAt:null},atomicForm())).error).toContain('重新整理');
    expect(scoringMocks.correct).not.toHaveBeenCalled();
  });
  it.each(['stale_revision','stale_target'] as const)('never retries or revalidates %s',async(code)=>{
    scoringMocks.correct.mockResolvedValue({ok:false,code});
    expect(await saveScore({error:null,savedAt:null},atomicForm())).toEqual({
      error:'這場比賽的資料已更新，請重新整理頁面後再試。',savedAt:null,
    });
    expect(scoringMocks.correct).toHaveBeenCalledTimes(1);
    expect(scoringMocks.revalidatePath).not.toHaveBeenCalled();
  });
  it('shows the publication requirement returned by the score RPC',async()=>{
    scoringMocks.correct.mockResolvedValue({ok:false,code:'not_published'});
    expect(await saveScore({error:null,savedAt:null},atomicForm())).toEqual({
      error:'賽事尚未發布，發布後才能記錄比分。',savedAt:null,
    });
    expect(scoringMocks.revalidatePath).not.toHaveBeenCalled();
  });
  it('asks the owner to verify an unknown outcome before submitting again',async()=>{
    scoringMocks.correct.mockResolvedValue({ok:false,code:'unknown'});
    expect(await saveScore({error:null,savedAt:null},atomicForm())).toEqual({
      error:'無法確認比分是否已儲存。請先重新整理並核對目前比分，確認前不要再次送出。',savedAt:null,
    });
    expect(scoringMocks.correct).toHaveBeenCalledTimes(1);
    expect(scoringMocks.revalidatePath).not.toHaveBeenCalled();
  });
  it('requires exact DB/TS blocked parity before showing details',async()=>{
    scoringMocks.plan.mockReturnValue({updates:[],voided:[],blocked:[{stageId:AT_S,matchId:AT_M,matchKey:'se:r2:m1',stageName:'決賽',stageFormat:'single_elim'}]});
    scoringMocks.correct.mockResolvedValue({ok:false,code:'blocked_dependency',blocked:[{stageId:AT_S,matchKey:'se:r2:m1'}]});
    expect((await saveScore({error:null,savedAt:null},atomicForm())).error).toBe('blocked detail');
    scoringMocks.correct.mockResolvedValue({ok:false,code:'blocked_dependency',blocked:[{stageId:AT_S,matchKey:'se:r3:m1'}]});
    expect((await saveScore({error:null,savedAt:null},atomicForm())).error).toBe('這場比賽的資料已更新，請重新整理頁面後再試。');
  });
  it('compares only the SQL-ordered bounded witness when there are 9+ blockers',async()=>{
    const blockers=Array.from({length:10},(_unused,index)=>({
      stageId:AT_S,matchId:`match-${10-index}`,matchKey:`se:r2:m${10-index}`,stageName:'決賽',stageFormat:'single_elim',
    })).reverse();
    scoringMocks.plan.mockReturnValue({updates:[],voided:[],blocked:blockers});
    const boundedKeys=['se:r2:m1','se:r2:m10','se:r2:m2','se:r2:m3','se:r2:m4','se:r2:m5','se:r2:m6','se:r2:m7'];
    scoringMocks.correct.mockResolvedValue({
      ok:false,code:'blocked_dependency',
      blocked:boundedKeys.map((matchKey)=>({stageId:AT_S,matchKey})),
    });

    expect((await saveScore({error:null,savedAt:null},atomicForm())).error).toBe('blocked detail');
    expect(scoringMocks.correct).toHaveBeenCalledTimes(1);
    expect(scoringMocks.blockMessage).toHaveBeenCalledWith(
      boundedKeys.map((matchKey)=>expect.objectContaining({stageId:AT_S,matchKey})),
    );
    expect(scoringMocks.revalidatePath).not.toHaveBeenCalled();
  });
  it('converts a legacy ends-mode row to the final-score-only write contract',async()=>{
    const legacyEnds=[{a:3,b:0},{a:0,b:2},{a:1,b:0}];
    scoringMocks.stages.mockResolvedValue([{...atomicStage,config:{...atomicStage.config,time:{mode:'ends',endsLimit:3,minutesPerEnd:8,bufferMinutes:5}}}]);
    scoringMocks.matches.mockResolvedValue([{...atomicMatch,scoreA:4,scoreB:2,endScores:legacyEnds,status:'playing'}]);
    const form=atomicForm();
    form.set('expectedScoreA','4');
    form.set('expectedScoreB','2');
    form.set('expectedStatus','playing');
    form.set('expectedEndScores','[[3,0],[0,2],[1,0]]');

    expect((await saveScore({error:null,savedAt:null},form)).error).toBeNull();
    expect(scoringMocks.correct.mock.calls[0][2]).toMatchObject({
      scoreA:4,scoreB:2,endScores:legacyEnds,status:'playing',
    });
    expect(scoringMocks.correct.mock.calls[0][3]).toEqual({
      scoreA:13,scoreB:7,endScores:null,status:'done',
    });
  });
  it('reopens a final-score-only ends match without inventing an empty legacy array',async()=>{
    scoringMocks.stages.mockResolvedValue([{...atomicStage,config:{...atomicStage.config,time:{mode:'ends',endsLimit:3,minutesPerEnd:8,bufferMinutes:5}}}]);
    scoringMocks.matches.mockResolvedValue([{...atomicMatch,scoreA:13,scoreB:7,endScores:null,status:'done'}]);
    const form=atomicForm();
    form.set('expectedScoreA','13');
    form.set('expectedScoreB','7');
    form.set('expectedStatus','done');
    form.set('intent','reopen');

    expect((await saveScore({error:null,savedAt:null},form)).error).toBeNull();
    expect(scoringMocks.correct.mock.calls[0][3]).toEqual({
      scoreA:13,scoreB:7,endScores:null,status:'playing',
    });
  });
  it('reopens a legacy ends match without changing its stored per-end representation',async()=>{
    const legacyEnds=[{a:6,b:0},{a:0,b:3},{a:6,b:0},{a:1,b:0}];
    scoringMocks.stages.mockResolvedValue([{...atomicStage,config:{...atomicStage.config,time:{mode:'ends',endsLimit:3,minutesPerEnd:8,bufferMinutes:5}}}]);
    scoringMocks.matches.mockResolvedValue([{...atomicMatch,scoreA:13,scoreB:3,endScores:legacyEnds,status:'done'}]);
    const form=atomicForm();
    form.set('expectedScoreA','13');
    form.set('expectedScoreB','3');
    form.set('expectedStatus','done');
    form.set('expectedEndScores','[[6,0],[0,3],[6,0],[1,0]]');
    form.set('intent','reopen');

    expect((await saveScore({error:null,savedAt:null},form)).error).toBeNull();
    expect(scoringMocks.correct.mock.calls[0][3]).toEqual({
      scoreA:13,scoreB:3,endScores:legacyEnds,status:'playing',
    });
  });
  it('rejects a stale legacy end breakdown even when its totals are unchanged',async()=>{
    const currentEnds=[{a:3,b:0},{a:0,b:2},{a:1,b:0}];
    scoringMocks.stages.mockResolvedValue([{...atomicStage,config:{...atomicStage.config,time:{mode:'ends',endsLimit:3,minutesPerEnd:8,bufferMinutes:5}}}]);
    scoringMocks.matches.mockResolvedValue([{...atomicMatch,scoreA:4,scoreB:2,endScores:currentEnds,status:'playing'}]);
    const form=atomicForm();
    form.set('expectedScoreA','4');
    form.set('expectedScoreB','2');
    form.set('expectedStatus','playing');
    form.set('expectedEndScores','[[2,0],[0,2],[2,0]]');

    expect((await saveScore({error:null,savedAt:null},form)).error).toContain('重新整理');
    expect(scoringMocks.correct).not.toHaveBeenCalled();
  });
});

it('reopen maps blocked_dependency after verifying the existing propagation witness', async () => {
  const nextStageId='50000000-0000-4000-8000-00000000f102';
  scoringMocks.stages.mockResolvedValue([atomicStage,{...atomicStage,id:nextStageId,stageOrder:2,name:'下一階段'}]);
  scoringMocks.matches.mockResolvedValue([{...atomicMatch,status:'done',scoreA:13,scoreB:7},{...atomicMatch,id:'70000000-0000-4000-8000-00000000f102',stageId:nextStageId,status:'playing',actualStartedAt:'2026-10-25T00:00:00Z'}]);
  scoringMocks.correct.mockResolvedValue({ok:false,code:'blocked_dependency',blocked:[{stageId:nextStageId,matchKey:'se:r1:m1'}]});
  const form=atomicForm();form.set('intent','reopen');form.set('expectedStatus','done');form.set('expectedScoreA','13');form.set('expectedScoreB','7');
  expect(await saveScore({error:null,savedAt:null},form)).toEqual({error:'後續場次已開始，無法復原，請用「更正」。',code:'blocked_dependency',savedAt:null});
});
