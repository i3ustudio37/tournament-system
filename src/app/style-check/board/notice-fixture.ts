import type { BoardProps } from '@/app/(board)/board/[id]/Board';
import { boardStates } from './fixture';
import { opsFixture } from './ops-fixture';

export const noticeDraft = '國小組第 3 輪 11:20 開始，請各隊提前 10 分鐘到場地旁準備，謝謝';
export function noticeFixture(board: string): Pick<BoardProps, 'data' | 'ops' | 'initialUi'> | null {
  if (!['193', '194', '195', '196', '261', '268'].includes(board)) return null;
  const ops = structuredClone(opsFixture);
  // Public announcement contract uses createdAt; all dates are Taipei's fixture day.
  ops.announcements = [
    { id: 'notice-1', body: '場地 13 暫停使用，請改到場地 15 報到。', createdAt: '2026-11-12T11:02:00+08:00' },
    { id: 'notice-2', body: '午餐在 B 棟一樓領取，請各隊派一人。', createdAt: '2026-11-12T10:20:00+08:00' },
    { id: 'notice-3', body: '開幕典禮 9:00 在中央球場舉行。', createdAt: '2026-11-12T09:05:00+08:00' },
  ];
  const initialUi: BoardProps['initialUi'] = board === '261' || board === '268'
    ? { finished: board === '261' ? { stageId: 'senior-rr', title: '長青組 預賽打完', view: 'adv', round: null } : { stageId: 'swiss', title: '國小組 第 3 輪打完', view: 'draw', round: 3 } }
    : { announcement: { body: board === '196' ? '' : noticeDraft, confirm: board === '194' ? 'post' : board === '195' ? 'notice-2' : undefined, limited: board === '196' } };
  return { data: structuredClone(boardStates[215].data), ops, initialUi };
}
