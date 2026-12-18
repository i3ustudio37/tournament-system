// @vitest-environment jsdom
import { act, useLayoutEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveStatus } from './LiveStatus';
import { BottomSheet } from './phone/BottomSheet';
import { PhoneLiveProvider, useLiveOffline, useLivePause } from './phone/live-context';
import { PausedVeil } from './phone/PausedVeil';

const client = vi.hoisted(() => ({
  elapsed: 0,
  broadcast: () => {},
  status: (() => {}) as (status: string) => void,
  removeChannel: vi.fn(),
  router: { refresh: vi.fn() },
}));
vi.mock('next/navigation', () => ({ useRouter: () => client.router }));
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => {
    const channel = {
      on: (_type: string, _filter: unknown, callback: () => void) => {
        client.broadcast = callback;
        return channel;
      },
      subscribe: (callback: (status: string) => void) => {
        client.status = callback;
        return channel;
      },
    };
    return { channel: () => channel, removeChannel: client.removeChannel };
  },
}));
vi.mock('@/lib/public/refresh-policy', async (importOriginal) => {
  const policy = await importOriginal<typeof import('@/lib/public/refresh-policy')>();
  return {
    ...policy,
    createRefreshController: (options: Parameters<typeof policy.createRefreshController>[0]) =>
      policy.createRefreshController({ ...options, now: () => client.elapsed }),
  };
});

const readAt = '2026-12-10T02:00:00Z';
const fetchHead = vi.fn();
let container: HTMLDivElement;
let root: Root;
let visibility: DocumentVisibilityState;
let state: ReturnType<typeof useLivePause> & { offline: boolean };

function ReadLiveState() {
  const pause = useLivePause();
  const offline = useLiveOffline();
  useLayoutEffect(() => {
    state = { ...pause, offline };
  }, [pause, offline]);
  return null;
}

async function render(active = false, children: ReactNode = <PausedVeil />) {
  await act(async () => {
    root.render(
      <PhoneLiveProvider>
        <LiveStatus code="moon-cup" readAt={readAt} active={active} />
        <ReadLiveState />
        {children}
      </PhoneLiveProvider>,
    );
  });
}

async function advance(milliseconds: number) {
  client.elapsed += milliseconds;
  await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
}

async function subscribe() {
  await act(async () => { client.status('SUBSCRIBED'); });
  await advance(400);
  expectHead();
  fetchHead.mockClear();
  client.router.refresh.mockClear();
}

function expectHead(count = 1) {
  expect(fetchHead).toHaveBeenCalledTimes(count);
  expect(fetchHead).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ method: 'HEAD' }));
  expect(client.router.refresh).toHaveBeenCalledTimes(count);
}

function fire(target: EventTarget, type: string) {
  target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
}

function changeVisibility(next: DocumentVisibilityState) {
  visibility = next;
  fire(document, 'visibilitychange');
}

function veil(): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find((element) => element.textContent === '下滑更新');
  if (!button) throw new Error('pause veil missing');
  return button;
}

function touchDrag(button: HTMLButtonElement, dx: number, dy: number) {
  const start = { clientX: 150, clientY: 100 };
  const touch = new TouchEvent('touchstart', { bubbles: true, touches: [start as Touch] });
  const end = new TouchEvent('touchend', {
    bubbles: true, cancelable: true, changedTouches: [{ clientX: start.clientX + dx, clientY: start.clientY + dy } as Touch],
  });
  button.dispatchEvent(touch);
  button.dispatchEvent(end);
  return end.defaultPrevented;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client.elapsed = 0;
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  fetchHead.mockReset().mockImplementation(async () => new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', fetchHead);
  client.router.refresh.mockClear();
  client.removeChannel.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('public board foreground polling', () => {
  it('U3 sends no scheduled requests for five healthy minutes without an active match', async () => {
    await render();
    await subscribe();
    await advance(300_000);
    expect(fetchHead).not.toHaveBeenCalled();
    expect(client.router.refresh).not.toHaveBeenCalled();
  });

  it('U4 probes after three healthy active minutes and the debounce', async () => {
    await render(true);
    await subscribe();
    await advance(179_000);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(999);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(1);
    expectHead();
  });

  it('U5 probes every 15 seconds when the socket fails during a match', async () => {
    await render(true);
    await act(async () => { client.status('CHANNEL_ERROR'); });
    await advance(15_399);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(1);
    expectHead();
    await advance(15_000);
    expectHead(2);
  });

  it.each(['CHANNEL_ERROR', 'connecting'] as const)('U6 waits three minutes without an active match when %s', async (link) => {
    await render();
    if (link === 'CHANNEL_ERROR') await act(async () => { client.status(link); });
    await advance(14_000);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(165_000);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(1_399);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(1);
    expectHead();
  });

  it('U7 starts three-minute backup polls when active changes without resubscribing', async () => {
    await render();
    await subscribe();
    await render(true);
    expect(client.removeChannel).not.toHaveBeenCalled();
    await advance(180_399);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(1);
    expectHead();
  });

  it('U8 drops pending work and all background triggers, then refreshes once on return', async () => {
    await render(true);
    await subscribe();
    act(() => { client.broadcast(); });
    await advance(200);
    act(() => { changeVisibility('hidden'); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      client.broadcast();
      client.status('SUBSCRIBED');
    });
    await advance(600_000);
    expect(fetchHead).not.toHaveBeenCalled();

    act(() => { changeVisibility('visible'); client.broadcast(); });
    await advance(399);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(1);
    expectHead();
  });

  it('U8 checks visibility again at debounce expiry even before a visibility event arrives', async () => {
    await render();
    act(() => { client.broadcast(); });
    visibility = 'hidden';
    await advance(400);
    expect(fetchHead).not.toHaveBeenCalled();
  });
});

describe('public board inactivity and resume', () => {
  it('U9 pauses at 30 minutes, drops queued work, and restores the current cadence on resume', async () => {
    await render();
    await subscribe();
    await advance(1_799_399);
    act(() => { client.broadcast(); });
    await advance(201);
    expect(state.paused).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { client.broadcast(); client.status('SUBSCRIBED'); });
    await advance(600_000);
    expect(fetchHead).not.toHaveBeenCalled();
    expect(client.removeChannel).not.toHaveBeenCalled();

    act(() => { state.resume(); });
    expect(state.paused).toBe(false);
    await advance(400);
    expectHead();
    await advance(180_000);
    expectHead();
  });

  it.each([
    { events: ['pointerdown'] }, { events: ['touchstart'] },
    { events: ['keydown'] }, { events: ['wheel'] },
    { events: ['touchstart', 'scroll'] }, { events: ['wheel', 'scroll'] },
  ])('U10 extends the idle deadline after $events', async ({ events }) => {
    await render();
    await subscribe();
    await advance(1_739_600);
    act(() => { for (const event of events) fire(container, event); });
    await advance(60_000);
    expect(state.paused).toBe(false);
    await advance(1_739_999);
    expect(state.paused).toBe(false);
    await advance(1);
    expect(state.paused).toBe(true);
  });

  it.each(['programmatic scroll', 'mouse movement'])('U10b does not reset the idle deadline on %s', async (input) => {
    await render();
    await subscribe();
    await advance(1_739_600);
    act(() => { fire(container, input === 'programmatic scroll' ? 'scroll' : 'mousemove'); });
    await advance(60_000);
    expect(state.paused).toBe(true);
  });

  it.each(['downward drag', 'tap below the movement threshold', 'click', 'wheel', 'keydown', 'foreground'] as const)('U11 resumes via %s and sends one HEAD', async (input) => {
    await render();
    await subscribe();
    await advance(1_799_600);
    expect(state.paused).toBe(true);
    act(() => {
      switch (input) {
        case 'downward drag': expect(touchDrag(veil(), 0, 60)).toBe(true); break;
        case 'tap below the movement threshold': {
          const button = veil();
          expect(touchDrag(button, 6, 7)).toBe(false);
          button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
          break;
        }
        case 'click': veil().click(); break;
        case 'wheel': fire(veil(), 'wheel'); break;
        case 'keydown': fire(document, 'keydown'); break;
        case 'foreground': changeVisibility('hidden'); changeVisibility('visible'); break;
      }
      client.broadcast();
      client.status('SUBSCRIBED');
    });
    expect(state.paused).toBe(false);
    await advance(399);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(1);
    await advance(400);
    expectHead();
  });

  it.each([
    ['upward', 0, -60], ['rightward', 60, 0], ['too short', 0, 30],
    ['mostly horizontal', 65, 60], ['not a tap', 6, 8],
  ] as const)('U11 ignores a %s drag and its synthesized click', async (_direction, dx, dy) => {
    await render();
    await subscribe();
    await advance(1_799_600);
    act(() => {
      const button = veil();
      touchDrag(button, dx, dy);
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    await advance(400);
    expect(state.paused).toBe(true);
    expect(fetchHead).not.toHaveBeenCalled();
  });

  it('U11 intercepts Escape before the open BottomSheet handles it', async () => {
    const close = vi.fn();
    await render(false, <BottomSheet title="面板" onClose={close}>內容</BottomSheet>);
    await subscribe();
    await advance(1_799_600);
    const dialog = container.querySelector('dialog')!;
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => { dialog.querySelector('button')!.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    expect(state.paused).toBe(false);
    await advance(400);
    expectHead();
    expect(close).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
    expect(dialog.hasAttribute('data-leaving')).toBe(false);
  });
});

describe('public board network events', () => {
  it('U15 publishes offline immediately without a probe and checks once on online', async () => {
    await render();
    await subscribe();
    act(() => { fire(window, 'offline'); });
    expect(state.offline).toBe(true);
    expect(fetchHead).not.toHaveBeenCalled();
    act(() => { fire(window, 'online'); });
    await advance(399);
    expect(fetchHead).not.toHaveBeenCalled();
    await advance(1);
    expectHead();
    expect(state.offline).toBe(false);
  });

  it.each(['hidden', 'paused'] as const)('U15 marks offline but skips online probes while %s', async (mode) => {
    await render();
    await subscribe();
    if (mode === 'paused') await advance(1_799_600);
    else act(() => { changeVisibility('hidden'); });
    act(() => { fire(window, 'offline'); fire(window, 'online'); });
    expect(state.offline).toBe(true);
    await advance(400);
    expect(fetchHead).not.toHaveBeenCalled();
  });

  it('U15 ignores a stale probe after offline and allows an immediate online probe', async () => {
    let completeProbe!: (response: Response) => void;
    fetchHead.mockImplementationOnce(() => new Promise<Response>((resolve) => { completeProbe = resolve; }));
    await render();
    act(() => { client.status('SUBSCRIBED'); });
    await advance(400);
    expect(fetchHead).toHaveBeenCalledOnce();
    expect(client.router.refresh).not.toHaveBeenCalled();

    act(() => { fire(window, 'offline'); fire(window, 'online'); });
    await act(async () => { completeProbe(new Response(null, { status: 200 })); });
    expect(state.offline).toBe(true);
    expect(client.router.refresh).not.toHaveBeenCalled();
    await advance(400);
    expect(fetchHead).toHaveBeenCalledTimes(2);
    expect(client.router.refresh).toHaveBeenCalledOnce();
    expect(state.offline).toBe(false);
  });
});
