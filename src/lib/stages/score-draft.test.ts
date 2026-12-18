import { afterEach, expect, it, vi } from 'vitest';
import { readScoreDraft, saveScoreDraft } from '@/app/(app)/t/[id]/scoring/scoreDraft';

afterEach(() => vi.unstubAllGlobals());

it('restores a draft only for the same ordered pair of teams and discards stale or legacy drafts', () => {
  const values = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  const form = new FormData(); form.set('scoreA', '9'); form.set('scoreB', '3');
  const draft = saveScoreDraft('same-match', form, null, 'A', 'B');
  expect(readScoreDraft('same-match', 'A', 'B')).toEqual(draft);
  expect(readScoreDraft('same-match', 'A', 'C')).toBeNull();
  expect(values.has('score-draft:same-match')).toBe(false);
  saveScoreDraft('same-match', form, null, 'A', 'B');
  expect(readScoreDraft('same-match', 'B', 'A')).toBeNull();
  values.set('score-draft:same-match', JSON.stringify({ scoreA: 9, scoreB: 3, endScores: null, endA: [], endB: [] }));
  expect(readScoreDraft('same-match', 'A', 'B')).toBeNull();
  expect(values.size).toBe(0);
});
