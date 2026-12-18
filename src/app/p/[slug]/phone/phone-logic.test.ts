import { describe, expect, it } from 'vitest';
import type { AnnouncementItem } from '@participant/push/announcements';
import { isIphoneUserAgent } from './device';
import { EDGE_WIDTH, layerFromHash, shouldSwipeBack, startsAtEdge } from './layers';
import { SEEN_UNAVAILABLE, unreadOf } from './announcement-seen';
import { headerStatusLine } from './status-line';

const item = (id: string, createdAt: string): AnnouncementItem => ({ id, body: id, createdAt, timeLabel: '' });
// Newest first, like `parseAnnouncements`.
const items = [item('c', '2026-08-01T05:00:00.000Z'), item('b', '2026-08-01T04:00:00.000Z'), item('a', '2026-08-01T03:00:00.000Z')];

describe('unread announcements (App follow-store rules)', () => {
  it('no announcements: nothing unread', () => {
    expect(unreadOf([], '')).toEqual([]);
  });
  it('first visit (no record): everything is unread, newest first', () => {
    expect(unreadOf(items, '').map((i) => i.id)).toEqual(['c', 'b', 'a']);
  });
  it('seen the newest: nothing unread', () => {
    expect(unreadOf(items, '2026-08-01T05:00:00.000Z')).toEqual([]);
  });
  it('a newer announcement since the record: only the newer ones', () => {
    expect(unreadOf(items, '2026-08-01T03:30:00.000Z').map((i) => i.id)).toEqual(['c', 'b']);
  });
  it('the newest was deleted: what is left is not newer than the record', () => {
    expect(unreadOf(items.slice(1), '2026-08-01T05:00:00.000Z')).toEqual([]);
  });
  it('unreadable storage counts as read', () => {
    expect(unreadOf(items, SEEN_UNAVAILABLE)).toEqual([]);
  });
});

describe('header status line (App statusLine wording)', () => {
  const base = { readAt: '2026-08-01T03:04:00.000Z', timeZone: 'Asia/Taipei', now: new Date('2026-08-01T03:30:00.000Z') };
  it('normal', () => {
    expect(headerStatusLine({ ...base, loading: false, offline: false, finished: false })).toBe('更新於 11:04');
  });
  it('refreshing', () => {
    expect(headerStatusLine({ ...base, loading: true, offline: true, finished: true })).toBe('更新中…');
  });
  it('offline, with the day when the data is from another day', () => {
    expect(headerStatusLine({ ...base, loading: false, offline: true, finished: false })).toBe('離線，資料更新於 11:04');
    expect(headerStatusLine({ ...base, now: new Date('2026-08-03T03:30:00.000Z'), loading: false, offline: true, finished: false })).toBe('離線，資料更新於 8/1 11:04');
  });
  it('all matches finished, unless offline', () => {
    expect(headerStatusLine({ ...base, loading: false, offline: false, finished: true })).toBe('全部比賽已結束');
    expect(headerStatusLine({ ...base, loading: false, offline: true, finished: true })).toBe('離線，資料更新於 11:04');
  });
});

describe('layers and gestures', () => {
  it('reads the depth from the hash', () => {
    expect(layerFromHash('')).toBe(0);
    expect(layerFromHash('#settings')).toBe(1);
    expect(layerFromHash('#settings-announcements')).toBe(2);
    expect(layerFromHash('#public-my-team')).toBe(0);
  });
  it('swipe back starts only at the left edge', () => {
    expect(startsAtEdge(0)).toBe(true);
    expect(startsAtEdge(EDGE_WIDTH)).toBe(true);
    expect(startsAtEdge(EDGE_WIDTH + 1)).toBe(false);
  });
  it('swipe back past a third of the width or fast enough', () => {
    expect(shouldSwipeBack(131, 0.1, 390)).toBe(true);
    expect(shouldSwipeBack(100, 0.1, 390)).toBe(false);
    expect(shouldSwipeBack(40, 0.6, 390)).toBe(true);
  });
});

describe('download-the-App area is for iPhone only', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1', true],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36', false],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15', false],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36', false],
  ])('%s -> %s', (ua, expected) => {
    expect(isIphoneUserAgent(ua)).toBe(expected);
  });
});
