import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { publicDirectoryV1Response } from './api-directory-v1';
import { parseDirectoryQuery, readDirectoryResult } from './directory';

const item = {
  code: 'taipei-2026', name: '臺北公開賽', startDate: '2026-10-11', endDate: '2026-10-12',
  venue: '河濱球場', status: 'ongoing',
};
const page = { tournaments: [item], nextOffset: null };
const defaults = { q: '', when: 'ongoing' as const, limit: 20, offset: 0 };

describe('directory API query', () => {
  it('defaults to ongoing, 20 results and offset zero', () => {
    expect(parseDirectoryQuery(new URLSearchParams())).toEqual(defaults);
  });
  it('trims a literal name/venue search and accepts the maximum page', () => {
    expect(parseDirectoryQuery(new URLSearchParams({ q: '  台北 %,_)  ', when: 'recent', limit: '50', offset: '50' })))
      .toEqual({ q: '台北 %,_)', when: 'recent', limit: 50, offset: 50 });
  });
  it.each([
    'when=finished', 'when=', 'when=ongoing&when=upcoming',
    'limit=0', 'limit=51', 'limit=-1', 'limit=1.5', 'limit=1e2', 'limit=', 'limit=20&limit=30',
    'offset=-1', 'offset=1.5', 'offset=1000001', 'offset=9007199254740993', 'offset=',
    'offset=0&offset=1', 'q=a&q=b', 'q=%00', 'q=a%0Ab', 'q=%7F', `q=${'字'.repeat(101)}`,
    'includeRegistration=', 'includeRegistration=true', 'includeRegistration=01', 'includeRegistration=%201',
    'includeRegistration=0&includeRegistration=1', 'includeRegistration=1&includeRegistration=1',
  ])('returns uncached 400 for %s without a database read', async (raw) => {
    const read = vi.fn();
    const result = await publicDirectoryV1Response(new URLSearchParams(raw), read);
    expect(result.status).toBe(400);
    expect(await result.json()).toEqual({ error: 'invalid_query' });
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(result.headers.has('Vercel-CDN-Cache-Control')).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
  it('accepts a 100-character query including supplementary Unicode', () => {
    expect(parseDirectoryQuery(new URLSearchParams({ q: '🏆'.repeat(100) }))?.q).toBe('🏆'.repeat(100));
  });
});

describe('directory API responses', () => {
  it('returns only contract fields and the same five-second CDN headers as snapshots', async () => {
    const read = vi.fn().mockResolvedValue({
      tournaments: [{ ...item, owner_id: 'private', contacts: ['private'], listed_in_directory: true }],
      nextOffset: null, q: 'private-search',
    });
    const response = await publicDirectoryV1Response(new URLSearchParams({ q: '臺北' }), read);
    expect(read).toHaveBeenCalledExactlyOnceWith({ ...defaults, q: '臺北' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ contractVersion: 1, timeZone: 'Asia/Taipei', ...page });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('max-age=5');
    expect(response.headers.get('X-Contract-Version')).toBe('1');
    expect(response.headers.has('CDN-Cache-Control')).toBe(false);
    expect(response.headers.has('Set-Cookie')).toBe(false);
  });
  it('returns an empty list as 200', async () => {
    const result = await publicDirectoryV1Response(new URLSearchParams(), async () => ({ tournaments: [], nextOffset: null }));
    expect(result.status).toBe(200);
    expect((await result.json()).tournaments).toEqual([]);
  });
  it('keeps the filters on offset pagination', async () => {
    const read = vi.fn().mockResolvedValue({ tournaments: [item], nextOffset: 4 });
    const response = await publicDirectoryV1Response(new URLSearchParams({ q: '河濱', limit: '1', offset: '3' }), read);
    expect(read).toHaveBeenCalledExactlyOnceWith({ ...defaults, q: '河濱', limit: 1, offset: 3 });
    expect((await response.json()).nextOffset).toBe(4);
  });
  it.each(['ongoing', 'upcoming', 'recent'] as const)('passes the %s period and accepts its status', async (when) => {
    const read = vi.fn().mockResolvedValue({ tournaments: [{ ...item, status: when === 'recent' ? 'finished' : when }], nextOffset: null });
    const result = await publicDirectoryV1Response(new URLSearchParams({ when }), read);
    expect(result.status).toBe(200);
    expect(read).toHaveBeenCalledExactlyOnceWith({ ...defaults, when });
  });
  it('does not log search text or raw errors on failures', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await publicDirectoryV1Response(new URLSearchParams({ q: 'secret' }), async () => { throw new Error('secret'); });
      expect(result.status).toBe(503);
      expect(await result.json()).toEqual({ error: 'unavailable' });
      expect(result.headers.get('Cache-Control')).toBe('no-store');
      expect(result.headers.has('Vercel-CDN-Cache-Control')).toBe(false);
      expect(log).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });
  it.each([
    null, {}, { tournaments: null, nextOffset: null },
    { tournaments: [item, item], nextOffset: null },
    { tournaments: [{ ...item, startDate: '2026-02-30' }], nextOffset: null },
    { tournaments: [{ ...item, endDate: '2026-01-01' }], nextOffset: null },
    { tournaments: [{ ...item, status: 'draft' }], nextOffset: null },
    { tournaments: [{ ...item, venue: 1 }], nextOffset: null },
    { tournaments: [{ ...item, code: 'INVALID' }], nextOffset: null },
    { tournaments: [item] }, { tournaments: [item], nextOffset: '1' },
    { tournaments: [item], nextOffset: 99 }, { tournaments: [], nextOffset: 1 },
  ])('rejects malformed or oversized RPC results with uncached 503 (%j)', async (raw) => {
    const result = await publicDirectoryV1Response(new URLSearchParams({ limit: '1' }), async () => raw);
    expect(result.status).toBe(503);
    expect(result.headers.has('Vercel-CDN-Cache-Control')).toBe(false);
  });
  it.each(['', 'includeRegistration=0'])('preserves the old snapshot wire bytes (%s)', async (params) => {
    const fixture = JSON.parse(readFileSync(new URL('./contract/__snapshots__/v1-directory.json', import.meta.url), 'utf8'));
    expect(readDirectoryResult(page, defaults)).toEqual(fixture);
    const read = vi.fn().mockResolvedValue(page);
    const response = await publicDirectoryV1Response(new URLSearchParams(params), read);
    expect(read).toHaveBeenCalledExactlyOnceWith(defaults);
    expect(await response.text()).toBe(JSON.stringify(fixture));
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('max-age=5');
  });

  it('serves only opt-in fields in a separate uncached page', async () => {
    const summary = {
      ...item, status: 'upcoming', dates: [item.startDate, item.endDate], introPath: `/p/${item.code}/intro`,
      registrationOpen: true, schedulePublished: false,
    };
    const read = vi.fn().mockResolvedValue({ tournaments: [{ ...summary, id: 'private', contacts: ['private'] }], nextOffset: 2 });
    const response = await publicDirectoryV1Response(new URLSearchParams('includeRegistration=1&when=upcoming&limit=1&offset=1'), read);
    expect(read).toHaveBeenCalledExactlyOnceWith({ ...defaults, when: 'upcoming', limit: 1, offset: 1, includeRegistration: true });
    expect(response.status).toBe(200);
    expect([...response.headers]).toEqual([
      ['cache-control', 'no-store'], ['content-type', 'application/json; charset=utf-8'], ['x-contract-version', '1'],
    ]);
    expect(await response.json()).toEqual({ contractVersion: 1, timeZone: 'Asia/Taipei', tournaments: [summary], nextOffset: 2 });
  });

  it.each([
    { dates: [] }, { dates: [item.endDate, item.startDate] }, { dates: [item.startDate, '2026-10-32', item.endDate] },
    { introPath: '/p/different/intro' }, { introPath: null }, { registrationOpen: false }, { schedulePublished: 'false' },
  ])('rejects malformed opt-in projections (%j)', async (fields) => {
    const summary = {
      ...item, status: 'upcoming', dates: [item.startDate, item.endDate], introPath: `/p/${item.code}/intro`,
      registrationOpen: true, schedulePublished: false, ...fields,
    };
    const response = await publicDirectoryV1Response(new URLSearchParams('when=upcoming&includeRegistration=1'),
      async () => ({ tournaments: [summary], nextOffset: null }));
    expect(response.status).toBe(503);
    expect(response.headers.has('Vercel-CDN-Cache-Control')).toBe(false);
  });
});
