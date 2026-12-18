import {expect,it} from 'vitest';
import {fixtureBoard} from '@/lib/public/contract-fixture';
import {organizerFixture} from '@/lib/board/ops-fixture';
import {buildBoardData} from '@/lib/board/model';
import {buildInfoView} from '@/lib/board/info-model';
it('224 marks withdrawn team in list and page, hides next, preserves recorded stats',()=>{
 const {snapshot,ops}=organizerFixture(fixtureBoard());const id=snapshot.teams[0].id;
 const matches=buildBoardData(snapshot,[],0).matches;
 const before=buildInfoView(snapshot,ops,matches),after=buildInfoView(snapshot,ops,matches,new Set([id]));
 expect(after.teams.flatMap(g=>g.teams).find(t=>t.id===id)?.withdrawn).toBe(true);
 expect(after.pages[id]?.withdrawn).toBe(true);expect(after.pages[id]?.next).toBeNull();
 expect(after.pages[id]?.matches).toEqual(before.pages[id]?.matches);expect(after.pages[id]?.record).toEqual(before.pages[id]?.record);
});
