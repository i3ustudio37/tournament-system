// @vitest-environment jsdom
import { act,createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect,it,vi } from 'vitest';
import { InfoTab } from '@/app/(board)/board/[id]/InfoTab';
import { infoFixture } from '@/app/style-check/board/info-fixture';
const mocks=vi.hoisted(()=>({preview:vi.fn(),withdraw:vi.fn(),reinstate:vi.fn()}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams('team=晚晴隊')}));
vi.mock('@/app/(board)/board/[id]/actions',()=>({previewWithdrawTeam:mocks.preview,withdrawTeam:mocks.withdraw,reinstateTeam:mocks.reinstate}));
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
it('223 requires confirmation and stale revision reloads list and clears checkbox',async()=>{
 mocks.preview.mockResolvedValueOnce({ok:true,revision:4,matches:[{matchNo:16,opponent:'康寧隊',forfeitWinScore:13}]}).mockResolvedValueOnce({ok:true,revision:5,matches:[{matchNo:17,opponent:'頤年隊',forfeitWinScore:13}]});
 mocks.withdraw.mockResolvedValue({ok:false,code:'stale_revision'});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try{
  await act(async()=>root.render(createElement(InfoTab,{tournamentId:'t',division:'',info:infoFixture('222')!.info})));
  const button=(text:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent===text)!;
  await act(async()=>button('整隊退賽').click());
  expect(button('確定退賽').disabled).toBe(true);expect(host.textContent).toContain('康寧隊');
  await act(async()=>host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  expect(button('確定退賽').disabled).toBe(false);
  await act(async()=>button('確定退賽').click());
  expect(mocks.withdraw).toHaveBeenCalledExactlyOnceWith('t','晚晴隊',4);
  expect(mocks.preview).toHaveBeenCalledTimes(2);
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  expect(button('確定退賽').disabled).toBe(true);expect(host.querySelector('[role=dialog]')!.textContent).toContain('頤年隊');
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('keeps team information visible but disables withdrawal when state is unavailable',async()=>{
 mocks.preview.mockClear();
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try{
  await act(async()=>root.render(createElement(InfoTab,{tournamentId:'t',division:'',info:infoFixture('222')!.info,withdrawalAvailable:false})));
  const button=[...host.querySelectorAll('button')].find(b=>b.textContent==='整隊退賽')!;
  expect(button.disabled).toBe(true);
  expect(host.textContent).toContain('晚晴隊');
  await act(async()=>button.click());
  expect(mocks.preview).not.toHaveBeenCalled();
  expect(host.querySelector('[role=dialog]')).toBeNull();
 }finally{await act(async()=>root.unmount());host.remove();}
});

it.each([
 { ordinaryScore: 13, laterScore: 11, forfeitLoseScore: undefined, expected: ['13：0', '0：11'] },
 { ordinaryScore: 7, laterScore: 7, forfeitLoseScore: undefined, expected: ['7：0', '0：7'] },
 { ordinaryScore: 7, laterScore: 7, forfeitLoseScore: 3, expected: ['7：3', '3：7'] },
])('shows opponent-first scores $expected for ordinary and later withdrawals', async ({ ordinaryScore, laterScore, forfeitLoseScore, expected }) => {
 const loser = forfeitLoseScore === undefined ? {} : {forfeitLoseScore};
 mocks.preview.mockReset().mockResolvedValue({ok:true,revision:6,matches:[
  {matchNo:16,opponent:'康寧隊',forfeitWinScore:ordinaryScore,...loser,opponentWins:true},
  {matchNo:17,opponent:'頤年隊',forfeitWinScore:laterScore,...loser,opponentWins:false},
 ]});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try{
  await act(async()=>root.render(createElement(InfoTab,{tournamentId:'t',division:'',info:infoFixture('222')!.info})));
  await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='整隊退賽')!.click());
  expect([...host.querySelectorAll('[role=dialog] li b')].map(b=>b.textContent)).toEqual(expected);
 }finally{await act(async()=>root.unmount());host.remove();}
});
