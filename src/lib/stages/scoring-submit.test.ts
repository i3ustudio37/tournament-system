import { beforeEach, expect, it, vi } from 'vitest';
import { redirect } from 'next/navigation';

const save = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: save }));
import { submitScore } from '@/app/(app)/t/[id]/scoring/submit';

const UNKNOWN_SCORE_ERROR =
  '無法確認比分是否已儲存。請先重新整理並核對目前比分，確認前不要再次送出。';

beforeEach(() => vi.resetAllMocks());

it('keeps a lost transport response uncertain, clears savedAt and never retries', async () => {
  save.mockRejectedValue(new TypeError('Failed to fetch'));
  const form = new FormData();
  const previous = { error: null, savedAt: 123 };
  expect(await submitScore(previous, form)).toEqual({
    error: '無法確認比分是否已儲存。請先重新整理並核對目前比分，確認前不要再次送出。',
    savedAt: null,
  });
  expect(save).toHaveBeenCalledExactlyOnceWith(previous, form);
});

it.each([
  ['a rejected request', () => save.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
  ['a resolved unknown outcome', () => save.mockResolvedValueOnce({ error: UNKNOWN_SCORE_ERROR, savedAt: null })],
])('fences a second submission after %s', async (_scenario, arrangeFirstAttempt) => {
  arrangeFirstAttempt();
  const form = new FormData();
  const unknown = await submitScore({ error: null, savedAt: null }, form);

  expect(unknown).toEqual({ error: UNKNOWN_SCORE_ERROR, savedAt: null });
  expect(await submitScore(unknown, form)).toEqual(unknown);
  expect(save).toHaveBeenCalledTimes(1);
});

it.each([
  { error: null, savedAt: 123 },
  { error: '下游已有比分', savedAt: null },
])('preserves a resolved server outcome %j', async result => {
  save.mockResolvedValue(result);
  expect(await submitScore({ error: null, savedAt: null }, new FormData())).toBe(result);
  expect(save).toHaveBeenCalledTimes(1);
});

it('preserves the framework login redirect instead of swallowing it', async () => {
  save.mockImplementation(() => redirect('/login'));
  await expect(submitScore({ error: null, savedAt: null }, new FormData())).rejects.toThrow('NEXT_REDIRECT');
  expect(save).toHaveBeenCalledTimes(1);
});
