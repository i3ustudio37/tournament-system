import { expect, it, vi } from 'vitest';

const { redirect } = vi.hoisted(() => ({ redirect: vi.fn((path: string) => { throw new Error(`redirect:${path}`); }) }));
vi.mock('next/navigation', () => ({ redirect }));

it('sends an old score bookmark to the same tournament board', async () => {
  const { default: legacyRoute } = await import('@/app/(app)/t/[id]/scoring/page');
  await expect(legacyRoute({ params: Promise.resolve({ id: 'tournament-410' }) })).rejects.toThrow('redirect:/board/tournament-410');
  expect(redirect).toHaveBeenCalledWith('/board/tournament-410');
});
