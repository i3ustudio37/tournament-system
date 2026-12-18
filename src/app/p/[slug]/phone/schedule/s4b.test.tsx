// @vitest-environment jsdom
import { completeSheetClose } from '../test-helpers';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import postcss from 'postcss';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { match, twoDivisions } from '@participant/__fixtures__/snapshots';
import { PhoneChrome } from '../PhoneChrome';
import { all, byLabel, harness, press, q } from '../bracket/test-utils';
import { ScheduleBody } from './ScheduleBody';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(window.location.search), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);

function wide() {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width: 40rem)' || query === '(min-width: 64rem)', addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('scrollY', 0);
}
function snapshot() {
  const s = twoDivisions();
  s.matches = [0, 1, 2, 3].map((index) => match({ id: `wide-${index}`, matchNo: index + 1, courtNo: index % 2 + 1, scheduledAt: `2026-08-01T0${index + 1}:00:00Z` }));
  return s;
}
const send = (element: EventTarget, event: Event) => act(async () => { element.dispatchEvent(event); });

describe('S4b wide schedule controls and index', () => {
  it('keeps its own right-aligned control row and the520 capsule anchored to its right edge', async () => {
    wide();
    await h.mount(<PhoneChrome code="wide" announcements={[]} view="schedule"><ScheduleBody snapshot={snapshot()} /></PhoneChrome>);
    expect(q('[data-phone-schedule]')!.hasAttribute('data-wide')).toBe(true);
    expect(all('[data-schedule-controls]')).toHaveLength(1);
    expect(all('[data-schedule-controls] button')).toHaveLength(1);
    await press(byLabel('篩選賽程'));
    const panel = q('[role="dialog"]')!;
    expect(Number.parseFloat(panel.style.width)).toBe(520);
    expect(panel.style.transformOrigin).toBe('top right');
    const css = postcss.parse(readFileSync('src/app/p/[slug]/phone/capsules.module.css', 'utf8'));
    let controls = '';
    css.walkRules('.controls', (rule) => { controls = rule.toString(); });
    expect(controls).toContain('justify-content: flex-end');
    expect(controls).not.toContain('flex-wrap');
    const scheduleCss = readFileSync('src/app/p/[slug]/phone/schedule/schedule.module.css', 'utf8');
    expect(scheduleCss).toContain('.mobileSchedule[data-wide] .mobileControlPosition[data-floating]');
    expect(scheduleCss).toContain('max-width: var(--container)');
  });

  it('floats only after the control slot leaves the sticky header and drags immediately to a clear slot title', async () => {
    wide();
    const scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const section = this.getAttribute('data-schedule-section');
      const top = this.hasAttribute('data-phone-division-row') ? 44 : this.hasAttribute('data-schedule-controls') ? 116 - window.scrollY
        : this.hasAttribute('data-schedule-time-index') ? 154 : section !== null ? 200 + Number(section) * 600 - window.scrollY : 0;
      const height = this.className.includes('mobileSchedule') ? 3000 : this.hasAttribute('data-phone-division-row') ? 54
        : this.hasAttribute('data-schedule-time-index') ? 600 : 44;
      return { top, bottom: top + height, height, width: 834, left: 0, right: 834, x: 0, y: top, toJSON() {} };
    });
    const s = snapshot();
    const hrefs = { all: '?view=schedule', divisions: { 'div-1': '?d=1', 'div-2': '?d=2' } };
    await h.mount(<PhoneChrome code="wide" announcements={[]} view="schedule"><ScheduleBody snapshot={s} divisionHrefs={hrefs} /></PhoneChrome>);
    expect(q('[data-schedule-controls]')!.hasAttribute('data-floating')).toBe(false);
    expect(byLabel('時間刻度')).toBeNull();
    vi.stubGlobal('scrollY', 400);
    await send(window, new Event('scroll'));
    expect(q('[data-schedule-controls]')!.hasAttribute('data-floating')).toBe(true);
    const rail = byLabel('時間刻度')!;
    expect(rail).not.toBeNull();
    const pointer = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientY: 754 });
    Object.defineProperties(pointer, { pointerId: { value: 1 }, isPrimary: { value: true } });
    await send(rail, pointer);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1846, behavior: 'instant' });
    expect(q('[data-time-bubble]')!.textContent).toBe('約 12:00');
    await send(rail, new MouseEvent('pointerup', { bubbles: true }));
    expect(q('[data-time-bubble]')).toBeNull();
    await press(byLabel('篩選賽程'));
    expect(byLabel('時間刻度')).toBeNull();
    expect(q('[data-schedule-controls]')!.hasAttribute('data-floating')).toBe(true);
    await send(document, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await completeSheetClose();
    expect(q('[role="dialog"]')).toBeNull();
    expect(byLabel('時間刻度')).not.toBeNull();
    vi.stubGlobal('scrollY', 0);
    await send(window, new Event('scroll'));
    expect(q('[data-schedule-controls]')!.hasAttribute('data-floating')).toBe(false);
  });

  it('keeps the index below the division row even when one stage, day and court need no controls', async () => {
    wide();
    const s = snapshot();
    s.stages = s.stages.filter((stage) => stage.id === 'stage-rr');
    s.matches = s.matches.map((row) => ({ ...row, courtNo: 1 }));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.className.includes('mobileSchedule') ? 3000 : 54;
      const top = this.hasAttribute('data-phone-division-row') ? 44 : 0;
      return { top, bottom: top + height, height, width: 834, left: 0, right: 834, x: 0, y: top, toJSON() {} };
    });
    await h.mount(<PhoneChrome code="wide" announcements={[]} view="schedule"><ScheduleBody snapshot={s}
      divisionHrefs={{ all: '?view=schedule', divisions: { 'div-1': '?d=1', 'div-2': '?d=2' } }} /></PhoneChrome>);
    expect(q('[data-schedule-controls]')).toBeNull();
    expect(Number.parseFloat(q('[data-wide][class*="mobileSchedule"]')!.style.getPropertyValue('--schedule-wide-top'))).toBe(98);
    vi.stubGlobal('scrollY', 400);
    await send(window, new Event('scroll'));
    expect(byLabel('時間刻度')).not.toBeNull();
    expect(q('[data-has-filters]')).toBeNull();
  });
});
