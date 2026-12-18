import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicAnnouncements } from '@/app/p/[slug]/PublicAnnouncements';
import type { DatabaseClient } from '@/lib/supabase/server';
import { listPublicAnnouncements, normalizeAnnouncementBody } from './announcements';
import { fixtureBoard } from './contract-fixture';
import { toPublicTournamentV1 } from './contract/to-v1';

const announcements = [
  { id: 'new', body: '<script>alert(1)</script>\nhttps://example.com', createdAt: '2026-10-15T16:01:00Z' },
  { id: 'old', body: '第二則公告', createdAt: '2026-10-15T15:00:00Z' },
];
afterEach(() => vi.restoreAllMocks());

describe('announcement normalization and PostgreSQL character counts', () => {
  it.each([
    [' \t\r\n中文\r\n下一行\r尾\n ', '中文\n下一行\n尾'],
    ['\u3000文字\u3000', '\u3000文字\u3000'],
    ['\u00a0文字\ufeff', '\u00a0文字\ufeff'],
    [' \t\n\r ', ''],
  ])('normalizes %j without broad trim', (input, expected) => {
    expect(normalizeAnnouncementBody(input)).toBe(expected);
  });
  it.each([['😀', 1], ['中文', 2], ['e\u0301', 2], ['👨‍👩‍👧‍👦', 7], ['中😀e\u0301', 4]])(
    'counts code points for %j', (body, count) => {
      expect(Array.from(normalizeAnnouncementBody(String(body))).length).toBe(count);
    },
  );
});

describe('announcement RPC read', () => {
  it('maps only public columns and preserves the RPC ordering', async () => {
    const rpc = vi.fn().mockResolvedValue({ error: null, data: announcements.map(({ createdAt, ...a }) => ({ ...a, created_at: createdAt })) });
    expect(await listPublicAnnouncements('t1', { rpc } as unknown as DatabaseClient)).toEqual(announcements);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('public_announcements_v1', { p_tournament_id: 't1' });
  });
  it('returns an empty array on a successful empty read', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    expect(await listPublicAnnouncements('t1', { rpc } as unknown as DatabaseClient)).toEqual([]);
  });
  it.each(['error', 'reject', 'throw'])('omits unavailable data with a fixed log on %s', async (mode) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secret = new Error('do not log this input');
    const rpc = mode === 'throw' ? vi.fn(() => { throw secret; }) : mode === 'reject'
      ? vi.fn().mockRejectedValue(secret) : vi.fn().mockResolvedValue({ error: secret, data: null });
    expect(await listPublicAnnouncements('t1', { rpc } as unknown as DatabaseClient)).toBeUndefined();
    expect(log).toHaveBeenCalledExactlyOnceWith('[public] announcements unavailable');
  });
});

describe('public announcement text markup and contract', () => {
  it('escapes HTML, keeps line breaks and URLs as text, and formats Taipei explicitly', () => {
    const html = renderToStaticMarkup(createElement(PublicAnnouncements, { announcements }));
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;\nhttps://example.com');
    expect(html).not.toMatch(/<script|<a\b/);
    expect(html).toContain('2026/10/16 00:01');
    expect(html).toContain('公告由主辦方發布');
    expect(html).toContain('第二則公告');
    const source = readFileSync('src/app/p/[slug]/PublicAnnouncements.tsx', 'utf8');
    expect(source).not.toContain('dangerouslySetInnerHTML');
    expect(readFileSync('src/app/p/[slug]/board.module.css', 'utf8')).toContain('white-space: pre-line');
  });
  it('shows only the newest announcement when requested and hides an absent or empty section', () => {
    const html = renderToStaticMarkup(createElement(PublicAnnouncements, { announcements, latestOnly: true }));
    expect(html).toContain('https://example.com');
    expect(html).not.toContain('第二則公告');
    expect(renderToStaticMarkup(createElement(PublicAnnouncements, {}))).toBe('');
    expect(renderToStaticMarkup(createElement(PublicAnnouncements, { announcements: [] }))).toBe('');
  });
  it('adds the optional contract field without changing version and tolerates older data', () => {
    const board = fixtureBoard();
    const legacy = JSON.parse(JSON.stringify(toPublicTournamentV1(board)));
    expect(legacy).not.toHaveProperty('announcements');
    expect(legacy.contractVersion).toBe(1);
    expect(toPublicTournamentV1({ ...board, announcements })).toHaveProperty('announcements', announcements);
    expect(toPublicTournamentV1({ ...board, announcements: [] })).toHaveProperty('announcements', []);
  });
});
