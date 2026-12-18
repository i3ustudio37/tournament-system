// @vitest-environment jsdom
import { act } from 'react';
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clone, match, twoDivisions } from '@participant/__fixtures__/snapshots';
import { PhoneChrome } from '../PhoneChrome';
import { all, byLabel, follow, harness, press, pressText, q, uuid, withUuidTeams } from '../bracket/test-utils';
import { ScheduleBody } from './ScheduleBody';
import { currentTimeIndex } from './time-index';
import { scheduleFilterKey } from './schedule-store';
import { TimeIndex, type TimeIndexEntry } from './TimeIndex';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/p/2026-open-k3m9px',
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);

const entries: TimeIndexEntry[] = ['09:00', '10:00', '11:00', '13:00'].map((title, index) => ({ title, sectionIndex: index * 2, playing: index === 1 }));
const rail = () => byLabel('時間刻度')!;
const send = (element: EventTarget, event: Event) => act(async () => { element.dispatchEvent(event); });
function pointer(type: string, clientY: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientY });
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
  return event;
}
function railBounds() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 500, height: 400, width: 44, left: 346, right: 390, x: 346, y: 100, toJSON() {} });
}
const schedule = (snapshot = clone(), divisionId: string | null = null) =>
  <PhoneChrome code={snapshot.tournament.code} announcements={[]} view="schedule"><ScheduleBody snapshot={snapshot} divisionId={divisionId} /></PhoneChrome>;

describe('S3c time index', () => {
  it('centers ticks with 16 pixel spacing and keeps a live dot independent from the scroll marker', async () => {
    railBounds();
    await h.mount(<TimeIndex entries={entries} current={0} onJump={vi.fn()} />);
    expect(q('[data-time-tick="0"]')?.style.transform).toBe(`translateY(${176}px)`);
    expect(q('[data-time-tick="2"]')?.hasAttribute('data-playing')).toBe(true);
    expect(q('[data-time-tick="0"]')?.hasAttribute('data-current')).toBe(true);
    await h.rerender(<TimeIndex entries={entries} current={3} onJump={vi.fn()} />);
    expect(q('[data-time-tick="2"]')?.hasAttribute('data-playing')).toBe(true);
    expect(q('[data-time-tick="6"]')?.hasAttribute('data-current')).toBe(true);
  });
  const starts = (count: number): TimeIndexEntry[] => Array.from({ length: count }, (_, index) => {
    const minutes = 480 + index * 10;
    return { title: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`, sectionIndex: index * 2, playing: index === 1 };
  });
  function measureHeight(height: number) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 100 + height, height, width: 44, left: 346, right: 390, x: 346, y: 100, toJSON() {} });
  }

  it.each([[66, 22, 172, 336], [20, 20, 188, 304]])('lays out %i starts in 680 pixels as %i fixed-spaced, centered ticks', async (count, ticks, start, trackHeight) => {
    measureHeight(680);
    await h.mount(<TimeIndex entries={starts(count)} current={2} onJump={vi.fn()} />);
    const positions = all('[data-time-tick]').map(tick => Number(tick.style.transform.match(/[\d.]+/)![0]));
    expect(positions).toEqual(Array.from({ length: ticks }, (_, index) => start + index * 16));
    expect(680 - positions.at(-1)!).toBe(start);
    expect(rail().style.top).toBe(`${start - 22}px`);
    expect(rail().style.height).toBe(`${trackHeight + 44}px`);
    if (count === 66) {
      expect(all('[data-time-tick]').map(tick => Number(tick.dataset.timeTick))).toEqual(Array.from({ length: 22 }, (_, index) => index * 6));
      expect(q('[data-time-tick="0"]')!.hasAttribute('data-current')).toBe(true);
      expect(q('[data-time-tick="0"]')!.hasAttribute('data-playing')).toBe(true);
      expect(all('[data-playing]')).toHaveLength(1);
      expect(rail().getAttribute('aria-valuetext')).toBe('約 08:20');
      expect(rail().getAttribute('aria-valuemax')).toBe('66');
    }
  });

  it('jumps to a bucket member between ticks and previews the actual start time', async () => {
    measureHeight(680);
    const jump = vi.fn();
    await h.mount(<TimeIndex entries={starts(66)} current={0} onJump={jump} />);
    await send(rail(), pointer('pointerdown', 100 + 172));
    await send(rail(), pointer('pointermove', 100 + 172 + 8));
    expect(jump).toHaveBeenLastCalledWith(2);
    expect(q('[data-time-bubble]')!.textContent).toBe('約 08:10');
    expect(rail().getAttribute('aria-valuenow')).toBe('2');
    expect(q('[data-current]')!.getAttribute('data-time-tick')).toBe('0');
    await send(rail(), pointer('pointerup', 280));
    await send(rail(), new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(jump).toHaveBeenLastCalledWith(4);
    expect(rail().getAttribute('aria-valuetext')).toBe('約 08:20');
    expect(q('[data-current]')!.getAttribute('data-time-tick')).toBe('0');
    await send(rail(), new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(jump).toHaveBeenLastCalledWith(130);
    await send(rail(), new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(jump).toHaveBeenLastCalledWith(0);
  });

  it('keeps untimed sections separate when timed entries merge', async () => {
    measureHeight(680);
    const grouped = [...starts(66), { title: '時間待定', sectionIndex: 200, playing: true }, { title: '未排時間', sectionIndex: 202, playing: false }];
    await h.mount(<TimeIndex entries={grouped} current={67} onJump={vi.fn()} />);
    expect(all('[data-time-tick]')).toHaveLength(24);
    expect(q('[data-time-tick="200"]')!.hasAttribute('data-playing')).toBe(true);
    expect(q('[data-time-tick="202"]')!.hasAttribute('data-current')).toBe(true);
    expect(rail().getAttribute('aria-valuetext')).toBe('未排時間');
  });

  it('remeasures on resize and ResizeObserver updates, caps the track, and cleans up', async () => {
    measureHeight(680);
    const callbacks: (() => void)[] = [];
    const disconnect = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { callbacks.push(callback); }
      observe = observe;
      disconnect = disconnect;
    });
    await h.mount(<TimeIndex entries={starts(66)} current={0} onJump={vi.fn()} />);
    expect(observe).toHaveBeenCalledWith(q('[data-schedule-time-index]'));
    measureHeight(1400);
    await act(async () => { callbacks[0](); });
    expect(all('[data-time-tick]')).toHaveLength(22);
    expect(q('[data-time-tick="0"]')!.style.transform).toBe(`translateY(${532}px)`);
    measureHeight(400);
    await send(window, new Event('resize'));
    expect(all('[data-time-tick]')).toHaveLength(11);
    expect(Number.parseFloat(rail().style.height)).toBe(204);
    await h.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('limits touch padding to available height and leaves the outer edge scrollable', async () => {
    measureHeight(60);
    await h.mount(<TimeIndex entries={entries} current={0} onJump={vi.fn()} />);
    expect(Number.parseFloat(rail().style.top)).toBe(0);
    expect(Number.parseFloat(rail().style.height)).toBe(60);
    const outside = new Event('touchstart', { bubbles: true, cancelable: true });
    await send(q('[data-schedule-time-index]')!, outside);
    expect(outside.defaultPrevented).toBe(false);
    const css = postcss.parse(readFileSync('src/app/p/[slug]/phone/schedule/schedule.module.css', 'utf8'));
    const declarations = (selector: string) => {
      const values: Record<string, string> = {};
      css.walkRules(selector, rule => { rule.walkDecls(decl => { values[decl.prop] = decl.value; }); });
      return values;
    };
    expect(declarations('.timeIndex')['pointer-events']).toBe('none');
    expect(declarations('.timeIndex')['touch-action']).toBeUndefined();
    expect(declarations('.timeIndexTouch')['pointer-events']).toBe('auto');
    expect(declarations('.timeIndexTouch')['touch-action']).toBe('none');
  });

  it('omits a rail with fewer than four slots', async () => {
    await h.mount(<TimeIndex entries={entries.slice(0, 3)} current={1} onJump={vi.fn()} />);
    expect(byLabel('時間刻度')).toBeNull();
  });

  it('blocks native rail touches with non-passive listeners and removes them on unmount', async () => {
    const add = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    await h.mount(<TimeIndex entries={entries} current={0} onJump={vi.fn()} />);
    const element = rail();
    const remove = vi.spyOn(element, 'removeEventListener');
    for (const type of ['touchstart', 'touchmove']) {
      const registration = add.mock.calls.find((call, index) =>
        add.mock.contexts[index] === element && call[0] === type);
      expect(registration).toEqual([type, expect.any(Function), { passive: false }]);
      const event = new Event(type, { bubbles: true, cancelable: true });
      await send(element, event);
      expect(event.defaultPrevented).toBe(true);
      const outside = new Event(type, { bubbles: true, cancelable: true });
      await send(document.body, outside);
      expect(outside.defaultPrevented).toBe(false);
    }
    await h.unmount();
    for (const type of ['touchstart', 'touchmove']) {
      const registration = add.mock.calls.find((call, index) =>
        add.mock.contexts[index] === element && call[0] === type)!;
      expect(remove).toHaveBeenCalledWith(type, registration[1]);
      const event = new Event(type, { cancelable: true });
      await send(element, event);
      expect(event.defaultPrevented).toBe(false);
    }
  });

  it('reattaches touch listeners when the rail returns after having fewer than four slots', async () => {
    await h.mount(<TimeIndex entries={entries.slice(0, 3)} current={0} onJump={vi.fn()} />);
    await h.rerender(<TimeIndex entries={entries} current={0} onJump={vi.fn()} />);
    const previous = rail();
    await h.rerender(<TimeIndex entries={entries.slice(0, 3)} current={0} onJump={vi.fn()} />);
    await h.rerender(<TimeIndex entries={entries} current={0} onJump={vi.fn()} />);
    expect(rail()).not.toBe(previous);
    for (const type of ['touchstart', 'touchmove']) {
      const removed = new Event(type, { cancelable: true });
      await send(previous, removed);
      expect(removed.defaultPrevented).toBe(false);
      const event = new Event(type, { cancelable: true });
      await send(rail(), event);
      expect(event.defaultPrevented).toBe(true);
    }
  });

  it.each(['pointerup', 'pointercancel', 'lostpointercapture'])('reports scrubbing until %s and clears only once', async (end) => {
    railBounds();
    const change = vi.fn();
    await h.mount(<TimeIndex entries={entries} current={0} onJump={vi.fn()} onScrubbingChange={change} />);
    await send(rail(), pointer('pointerdown', 100));
    expect(change.mock.calls).toEqual([[true]]);
    await send(rail(), pointer(end, 100));
    expect(change.mock.calls).toEqual([[true], [false]]);
    await send(rail(), pointer('lostpointercapture', 100));
    await h.unmount();
    expect(change.mock.calls).toEqual([[true], [false]]);
  });

  it('reports the end of an active scrub on unmount using the current callback', async () => {
    railBounds();
    const change = vi.fn();
    const latest = vi.fn();
    await h.mount(<TimeIndex entries={entries} current={0} onJump={vi.fn()} onScrubbingChange={change} />);
    await send(rail(), pointer('pointerdown', 100));
    await h.rerender(<TimeIndex entries={entries} current={0} onJump={vi.fn()} onScrubbingChange={latest} />);
    expect(change.mock.calls).toEqual([[true]]);
    expect(latest).not.toHaveBeenCalled();
    await h.unmount();
    expect(latest.mock.calls).toEqual([[false]]);
  });

  it('ignores non-primary pointers and secondary buttons', async () => {
    const change = vi.fn();
    await h.mount(<TimeIndex entries={entries} current={0} onJump={vi.fn()} onScrubbingChange={change} />);
    await send(rail(), new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    const secondary = new MouseEvent('pointerdown', { bubbles: true, button: 2 });
    Object.defineProperty(secondary, 'isPrimary', { value: true });
    await send(rail(), secondary);
    await h.unmount();
    expect(change).not.toHaveBeenCalled();
  });

  it('marks the current live slot and exposes its time to assistive technology', async () => {
    railBounds();
    await h.mount(<TimeIndex entries={entries} current={1} onJump={vi.fn()} />);
    expect(all('[data-time-tick]').map((tick) => [tick.hasAttribute('data-current'), tick.hasAttribute('data-playing')]))
      .toEqual([[false, false], [true, true], [false, false], [false, false]]);
    expect(rail().getAttribute('aria-valuetext')).toBe('約 10:00');
    expect(rail().getAttribute('aria-valuenow')).toBe('2');
  });

  it('jumps while dragging, previews one-line 約 HH:MM, and stops without a second jump on release', async () => {
    railBounds();
    const jump = vi.fn();
    await h.mount(<TimeIndex entries={entries} current={1} onJump={jump} />);
    await send(rail(), pointer('pointerdown', 100));
    expect(jump).toHaveBeenLastCalledWith(0);
    await send(rail(), pointer('pointermove', 500));
    expect(jump).toHaveBeenLastCalledWith(6);
    expect(q('[data-time-bubble]')!.textContent).toBe('約 13:00');
    expect(rail().getAttribute('aria-busy')).toBe('true');
    await send(rail(), pointer('pointermove', 495));
    expect(jump).toHaveBeenCalledTimes(2);
    await send(rail(), pointer('pointerup', 495));
    expect(jump).toHaveBeenCalledTimes(2);
    expect(q('[data-time-bubble]')).toBeNull();
    expect(rail().getAttribute('aria-valuenow')).toBe('4');
  });

  it('clears a canceled drag and supports keyboard navigation without vibration', async () => {
    railBounds();
    const jump = vi.fn();
    const vibrate = vi.fn();
    vi.stubGlobal('navigator', { ...navigator, vibrate });
    await h.mount(<TimeIndex entries={entries} current={1} onJump={jump} />);
    await send(rail(), pointer('pointerdown', 300));
    await send(rail(), pointer('pointercancel', 300));
    expect(q('[data-time-bubble]')).toBeNull();
    await send(rail(), new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(jump).toHaveBeenLastCalledWith(6);
    await send(rail(), new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(jump).toHaveBeenLastCalledWith(4);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('uses the first live slot, otherwise today’s last elapsed slot, and does not mark another date', () => {
    const nowMs = Date.parse('2026-08-01T03:30:00Z');
    expect(currentTimeIndex(entries, '2026-08-01', nowMs, 'Asia/Taipei')).toBe(1);
    const idle = entries.map((entry) => ({ ...entry, playing: false }));
    expect(currentTimeIndex(idle, '2026-08-01', nowMs, 'Asia/Taipei')).toBe(2);
    expect(currentTimeIndex(idle, '2026-08-02', nowMs, 'Asia/Taipei')).toBe(-1);
  });

  it.each(['pointerup', 'pointercancel'])('keeps the schedule rail mounted at the top during scrubbing until %s', async (end) => {
    vi.stubGlobal('innerHeight', 800);
    vi.stubGlobal('scrollY', 100);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.className.includes('mobileSchedule') ? 2000 : 400;
      const top = this.hasAttribute('data-schedule-section') ? -100 : 0;
      return { top, bottom: top + height, height, width: 390, left: 0, right: 390, x: 0, y: top, toJSON() {} };
    });
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {
      vi.stubGlobal('scrollY', 0);
      window.dispatchEvent(new Event('scroll'));
    });
    const snapshot = clone();
    snapshot.matches = entries.map((_, index) => match({ id: `slot-${index}`, scheduledAt: `2026-08-01T${String(index + 1).padStart(2, '0')}:00:00Z` }));
    await h.mount(schedule(snapshot));
    const element = rail();
    await send(element, pointer('pointerdown', 0));
    expect(scroll).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' });
    expect(window.scrollY).toBe(0);
    expect(rail()).toBe(element);
    await send(element, pointer('pointermove', 400));
    expect(rail()).toBe(element);
    expect(rail().getAttribute('aria-valuenow')).toBe('4');
    await send(element, pointer(end, 400));
    expect(byLabel('時間刻度')).toBeNull();
  });

  it('appears only after scrolling a list longer than two screens with at least four slots', async () => {
    vi.stubGlobal('innerHeight', 800);
    vi.stubGlobal('scrollY', 0);
    let contentHeight = 2000;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.className.includes('mobileSchedule') ? contentHeight : 100;
      return { top: 0, bottom: height, height, width: 390, left: 0, right: 390, x: 0, y: 0, toJSON() {} };
    });
    const snapshot = clone();
    snapshot.matches = entries.map((entry, index) => match({ id: `slot-${index}`, scheduledAt: `2026-08-01T${String(index + 1).padStart(2, '0')}:00:00Z`, status: entry.playing ? 'playing' : 'pending' }));
    await h.mount(schedule(snapshot));
    expect(byLabel('時間刻度')).toBeNull();
    vi.stubGlobal('scrollY', 100);
    await send(window, new Event('scroll'));
    expect(byLabel('時間刻度')).not.toBeNull();
    await h.unmount();
    snapshot.matches.pop();
    await h.mount(schedule(snapshot));
    expect(byLabel('時間刻度')).toBeNull();
    await h.unmount();
    snapshot.matches.push(match({ id: 'fourth', scheduledAt: '2026-08-01T04:00:00Z' }));
    contentHeight = 1500;
    await h.mount(schedule(snapshot));
    expect(byLabel('時間刻度')).toBeNull();
  });
});

describe('S3c schedule capsule', () => {
  function fixture() {
    const snapshot = withUuidTeams(twoDivisions());
    snapshot.matches = [
      match({ id: 'one', matchNo: 1, groupNo: 1, courtNo: 1, teamAId: uuid(1), teamBId: uuid(2) }),
      match({ id: 'two', matchNo: 2, groupNo: 2, courtNo: 2, teamAId: uuid(3), teamBId: uuid(4) }),
      match({ id: 'next', matchNo: 3, groupNo: 2, courtNo: 2, scheduledAt: '2026-08-02T01:00:00Z' }),
    ];
    snapshot.results.standings = [1, 2].map((groupNo) => ({ ...snapshot.results.standings[0], stageId: 'stage-rr', groupNo, groupLabel: groupNo === 1 ? 'A' : 'B' }));
    localStorage.setItem(scheduleFilterKey(snapshot.tournament.code), JSON.stringify({ divisionIds: ['div-1'], linkedD: '1', stageId: 'stage-rr' }));
    return snapshot;
  }

  it('shows follow-only plus the capsule and applies consecutive picks while keeping the four-row capsule open', async () => {
    const snapshot = fixture();
    follow(snapshot, uuid(1));
    await h.mount(schedule(snapshot, 'div-1'));
    expect(all('[data-schedule-controls] button').map((button) => button.textContent)).toEqual(['只看追蹤', '8/1・預賽']);
    await press(byLabel('篩選賽程'));
    const dialog = q('[role="dialog"]')!;
    expect(all('[role="group"]', dialog).map((row) => row.getAttribute('aria-label'))).toEqual(['日期', '階段', '小組', '場地']);
    expect(byLabel('階段', dialog)!.textContent).toBe('全部預賽›決賽');
    await pressText('2', byLabel('場地', dialog)!);
    expect(q('[role="dialog"]')).not.toBeNull();
    expect(byLabel('篩選賽程')!.textContent).toBe('8/1・預賽・場地 2');
    expect(all('section [class*="meta"]').map((row) => row.textContent)).toHaveLength(1);
    await pressText('B 組', byLabel('小組', dialog)!);
    expect(q('[role="dialog"]')).not.toBeNull();
    expect(byLabel('篩選賽程')!.textContent).toBe('8/1・預賽・B 組・場地 2');
    await pressText('8/2（日）', byLabel('日期', dialog)!);
    expect(q('[role="dialog"]')).not.toBeNull();
    expect(all('section [class*="meta"]').map((row) => row.textContent)).toEqual(['場次 3 · 預賽']);
    await pressText('8/1（六）', byLabel('日期', dialog)!);
    await press(byLabel('關閉篩選'));
    expect(q('[role="dialog"]')).toBeNull();
    await press(byLabel('只看追蹤'));
    expect(byLabel('只看追蹤')!.getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-phone-schedule]')!.textContent).toContain('沒有符合篩選的場次。');
    await press(byLabel('只看追蹤'));
    expect(byLabel('只看追蹤')!.getAttribute('aria-pressed')).toBe('false');
  });

  it('omits follow-only without followed teams and uses the wide capsule at40rem', async () => {
    const snapshot = fixture();
    await h.mount(schedule(snapshot, 'div-1'));
    expect(byLabel('只看追蹤')).toBeNull();
    await h.unmount();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width: 40rem)', addEventListener() {}, removeEventListener() {} }));
    await h.mount(schedule(snapshot, 'div-1'));
    expect(byLabel('賽程篩選條件')).toBeNull();
    expect(byLabel('篩選賽程')).not.toBeNull();
    expect(byLabel('時間刻度')).toBeNull();
  });
});
