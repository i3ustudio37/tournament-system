import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { emptyFollows, type FollowState } from './follows';

const store = vi.hoisted(() => ({ state: null as FollowState | null }));
vi.mock('@/app/p/[slug]/follow-store', () => ({
  useFollows: () => store.state,
  updateFollows: () => {},
}));
afterEach(() => { store.state = null; });

import { JoinFollowButton } from '@/app/p/[slug]/JoinFollowButton';

const A = '11111111-1111-4111-8111-111111111111';

function markup(state: FollowState) {
  store.state = state;
  return renderToStaticMarkup(createElement(JoinFollowButton, { code: 'summer-cup', name: '夏季盃' }));
}

describe('加入我的賽況 on the public board (Q7 = A)', () => {
  it('offers to join while the tournament is not in 我的賽況', () => {
    const html = markup(emptyFollows());
    expect(html).toContain('data-join-follow="not-joined"');
    expect(html).toContain('加入我的賽況');
    expect(html).not.toContain('已加入');
  });

  it('shows 已加入 with a remove button once joined, naming the follows it would drop', () => {
    const joined: FollowState = { ...emptyFollows(), tournaments: [{ code: 'summer-cup', name: '夏季盃', teamIds: [], addedAt: '' }] };
    const html = markup(joined);
    expect(html).toContain('data-join-follow="joined"');
    expect(html).toContain('已加入我的賽況');
    expect(html).toMatch(/<button[^>]*>移除<\/button>/);

    const following: FollowState = { ...emptyFollows(), tournaments: [{ code: 'summer-cup', name: '夏季盃', teamIds: [A], addedAt: '' }] };
    expect(markup(following)).toContain('移除（含 1 支追蹤的隊伍）');
  });

  it('is only on the real public page, not the organizer preview or an unpublished board', () => {
    const board = readFileSync(fileURLToPath(new URL('../../app/p/[slug]/PublicBoard.tsx', import.meta.url)), 'utf8');
    expect(board).toContain('{!preview && !unpublished && <JoinFollowButton code={tournament.publicSlug} name={tournament.name} />}');
  });
});
