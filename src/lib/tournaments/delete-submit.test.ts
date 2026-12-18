import { beforeEach, expect, it, vi } from 'vitest';
import { redirect } from 'next/navigation';

const deleteAction = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/actions', () => ({ deleteTournament: deleteAction }));

import { UNKNOWN_DELETE_ERROR } from '@/app/(app)/delete-messages';
import { submitDelete } from '@/app/(app)/delete-submit';

beforeEach(() => vi.resetAllMocks());

it('keeps a lost delete response uncertain, clears savedAt and never retries', async () => {
  deleteAction.mockRejectedValue(new TypeError('Failed to fetch'));
  const form = new FormData();
  const previous = { error: null, savedAt: 123 };

  await expect(submitDelete(previous, form)).resolves.toEqual({
    error: UNKNOWN_DELETE_ERROR,
    savedAt: null,
  });
  expect(deleteAction).toHaveBeenCalledExactlyOnceWith(previous, form);
});

it('preserves a resolved server outcome', async () => {
  const result = { error: null, savedAt: 123 };
  deleteAction.mockResolvedValue(result);

  await expect(
    submitDelete({ error: null, savedAt: null }, new FormData()),
  ).resolves.toBe(result);
  expect(deleteAction).toHaveBeenCalledTimes(1);
});

it('preserves the framework login redirect instead of swallowing it', async () => {
  deleteAction.mockImplementation(() => redirect('/login'));

  await expect(
    submitDelete({ error: null, savedAt: null }, new FormData()),
  ).rejects.toThrow('NEXT_REDIRECT');
  expect(deleteAction).toHaveBeenCalledTimes(1);
});
