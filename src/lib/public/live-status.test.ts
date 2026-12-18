import { describe, expect, it, vi } from 'vitest';

import {
  liveStatusCopy,
  PUBLIC_BOARD_EVENT,
  publicBoardTopic,
  refreshPublicBoardAfterSubscribe,
  subscribePublicBoard,
} from '@/app/p/[slug]/LiveStatus';

describe('public board subscription refresh', () => {
  it('refreshes after the initial subscription and each reconnection', () => {
    const refresh = vi.fn();

    expect(refreshPublicBoardAfterSubscribe('SUBSCRIBED', refresh)).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);

    expect(refreshPublicBoardAfterSubscribe('TIMED_OUT', refresh)).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);

    expect(refreshPublicBoardAfterSubscribe('SUBSCRIBED', refresh)).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

describe('public board header status (issue 195)', () => {
  it('shows 已完賽 instead of the live or connecting copy once every match is over', () => {
    for (const link of ['connecting', 'live', 'offline'] as const) {
      const copy = liveStatusCopy({ finished: true, link, httpOffline: false });

      expect(copy).toEqual({ tone: 'finished', label: '已完賽' });
    }
    expect(liveStatusCopy({ finished: true, link: 'live', httpOffline: true })).toEqual({ tone: 'finished', label: '已完賽' });
  });

  it('keeps the live, connecting and offline copy while matches are still running', () => {
    expect(liveStatusCopy({ finished: false, link: 'connecting', httpOffline: false })).toEqual({ tone: 'connecting', label: '連線中' });
    expect(liveStatusCopy({ finished: false, link: 'live', httpOffline: false })).toEqual({ tone: 'live', label: '即時更新中' });
    expect(liveStatusCopy({ finished: false, link: 'live', httpOffline: true })).toEqual({ tone: 'offline', label: '連線中斷，重試中' });
  });
});

describe('public board private broadcast channel (issue 181 S2, M18b)', () => {
  function fakeClient() {
    const calls: { topic?: string; options?: unknown; filters: Array<{ type: string; filter: unknown; handler: (payload: unknown) => void }>; onStatus?: (status: string) => void } = { filters: [] };
    const channel = {
      on(type: string, filter: unknown, handler: (payload: unknown) => void) {
        calls.filters.push({ type, filter, handler });
        return channel;
      },
      subscribe(callback: (status: string) => void) {
        calls.onStatus = callback;
        return channel;
      },
    };
    const client = {
      channel: vi.fn((topic: string, options?: unknown) => {
        calls.topic = topic;
        calls.options = options;
        return channel;
      }),
    };
    return { client, channel, calls };
  }

  it('uses the topic board:<code> and the changed event', () => {
    expect(publicBoardTopic('moon-cup-01')).toBe('board:moon-cup-01');
    expect(PUBLIC_BOARD_EVENT).toBe('changed');
  });

  it('joins board:<code> as a private channel and listens only for the broadcast changed event', () => {
    const { client, channel, calls } = fakeClient();
    const onChanged = vi.fn();
    const onStatus = vi.fn();

    const returned = subscribePublicBoard(client as never, 'moon-cup-01', onChanged, onStatus);

    expect(returned).toBe(channel);
    expect(client.channel).toHaveBeenCalledTimes(1);
    expect(calls.topic).toBe('board:moon-cup-01');
    expect(calls.options).toEqual({ config: { private: true } });
    expect(calls.filters.map(({ type, filter }) => ({ type, filter }))).toEqual([
      { type: 'broadcast', filter: { event: 'changed' } },
    ]);
  });

  it('calls onChanged for each changed broadcast, ignoring its payload, and forwards subscribe status', () => {
    const { client, calls } = fakeClient();
    const onChanged = vi.fn();
    const onStatus = vi.fn();

    subscribePublicBoard(client as never, 'moon-cup-01', onChanged, onStatus);

    calls.filters[0].handler({ type: 'broadcast', event: 'changed', payload: { id: 'x' } });
    calls.filters[0].handler({ type: 'broadcast', event: 'changed', payload: {} });
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(onChanged.mock.calls.every((args) => args.length === 0)).toBe(true);

    calls.onStatus?.('SUBSCRIBED');
    calls.onStatus?.('CHANNEL_ERROR');
    expect(onStatus.mock.calls).toEqual([['SUBSCRIBED'], ['CHANNEL_ERROR']]);
  });
});
