import { expect, it } from 'vitest';
import { announcementQuota, todayAnnouncements } from './announcements';

const now = Date.parse('2026-11-12T00:00:00+08:00');
const items = [
  { id: 'yesterday', body: '舊', createdAt: '2026-11-11T15:59:59Z' },
  { id: 'today', body: '新', createdAt: '2026-11-11T16:00:00Z' },
  { id: 'later', body: '新二', createdAt: '2026-11-12T05:00:00Z' },
];
it('filters by Taipei day and orders newest first, independent of UTC date', () => {
  expect(todayAnnouncements(items, now).map((x) => x.id)).toEqual(['later', 'today']);
});
it('counts only undeleted items and remembers a backend limit only for its Taipei day', () => {
  expect(announcementQuota(items, now, null)).toMatchObject({ remaining: 8, exhausted: false });
  expect(announcementQuota(items.slice(0, 2), now, null)).toMatchObject({ remaining: 9, exhausted: false });
  expect(announcementQuota(items, now, '2026-11-12').exhausted).toBe(true);
  expect(announcementQuota(items, now, '2026-11-11').exhausted).toBe(false);
  expect(announcementQuota(Array.from({ length: 10 }, (_, i) => ({ ...items[1], id: String(i) })), now, null)).toMatchObject({ remaining: 0, exhausted: true });
});
it('never prompts the terminal stage and does not replay a completed Swiss round', async () => {
  const { stageFinishedPrompt } = await import('./ops-model');
  const { noticeFixture } = await import('@/app/style-check/board/notice-fixture');
  const fixture = noticeFixture('261')!.ops!.list;
  const before = { ...fixture, stages: fixture.stages.map((row) => ({ ...row, state: 'playing' as const, nextStageId: null, nextRound: null })) };
  const after = { ...before, stages: before.stages.map((row) => ({ ...row, state: 'done' as const })) };
  expect(stageFinishedPrompt(before, after)).toEqual([]);
});
