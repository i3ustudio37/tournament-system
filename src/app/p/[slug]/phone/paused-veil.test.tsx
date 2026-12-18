// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appRankSummary } from '@participant/model/appRankColumns';
import type { CrossTable } from '@/app/(app)/t/[id]/bracket/model';
import { TournamentShareButton } from '@/components/TournamentShare';
import { PublicCrossTable } from '../PublicRoundRobin';
import { BottomSheet } from './BottomSheet';
import { Fullscreen } from './bracket/Fullscreen';
import { PhoneLiveProvider, usePublishPause } from './live-context';
import { PausedVeil } from './PausedVeil';
import { PhoneChrome } from './PhoneChrome';
import { RankFullscreen } from './standings/RankFullscreen';
import { RankOrder } from './standings/RankOrder';
import { UnreadSheet } from './UnreadSheet';

const code = 'moon-cup';
const resume = vi.fn();
const showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
const nativeShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
const announcement = { id: 'announcement', body: '賽事公告', createdAt: '2026-12-10T02:00:00Z', timeLabel: '12/10 10:00' };
const rankOrder = <RankOrder summary={appRankSummary([], ['勝場數', '商率'], false)} />;
const crossTable: CrossTable = {
  groupNo: 1, label: 'A',
  entrants: [{ id: 'a', name: '甲隊' }, { id: 'b', name: '乙隊' }],
  cells: new Map([
    ['a', new Map([['b', { timing: null, overdueWindow: null, actualClock: null, text: '—', outcome: 'pending', matchNo: 1 }]])],
  ]),
};

let root: Root;
let container: HTMLDivElement;
let inertSibling: HTMLElement;

function Reporter({ paused }: { paused: boolean }) {
  usePublishPause(paused, resume);
  return null;
}

async function render(paused: boolean, children: ReactNode = <PausedVeil />) {
  await act(async () => {
    root.render(
      <PhoneLiveProvider>
        <Reporter paused={paused} />
        {children}
      </PhoneLiveProvider>,
    );
  });
}

function veil(host: ParentNode = container) {
  return [...host.querySelectorAll('button')].find((button) => button.textContent === '下滑更新');
}

const click = async (button: HTMLElement) => act(async () => { button.click(); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { value: showModal, configurable: true });
  showModal.mockClear();
  resume.mockClear();
  container = document.createElement('div');
  inertSibling = document.createElement('aside');
  inertSibling.inert = true;
  document.body.append(container, inertSibling);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  inertSibling.remove();
  if (nativeShowModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', nativeShowModal);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  vi.unstubAllGlobals();
});

describe('public board pause veil', () => {
  it('U13 renders only while paused, with a native button name and DS arrow', async () => {
    await render(false);
    expect(container.querySelector('button')).toBeNull();
    await render(true);
    const button = veil()!;
    expect(button).toBeInstanceOf(HTMLButtonElement);
    expect(button.type).toBe('button');
    expect(button.hasAttribute('aria-label')).toBe(false);
    expect(button.querySelector('span > svg.lucide-arrow-down[aria-hidden="true"]')).not.toBeNull();
    await render(false);
    expect(container.querySelector('button')).toBeNull();
  });

  it.each([
    ['Fullscreen', <Fullscreen key="bracket" title="賽程圖" onClose={() => {}} table>表格</Fullscreen>],
    ['RankFullscreen', <RankFullscreen key="rank" title="排名" onClose={() => {}}>排名</RankFullscreen>],
    ['BottomSheet', <BottomSheet key="match" title="比賽" onClose={() => {}}>比分</BottomSheet>],
    ['UnreadSheet', <UnreadSheet key="unread" code={code} items={[announcement]} onClose={() => {}} />],
  ] as const)('U14 mounts the veil as a direct child of an open %s dialog', async (_name, element) => {
    await render(true, element);
    const dialog = container.querySelector('dialog[open]')!;
    expect(showModal).toHaveBeenCalledOnce();
    const button = veil(dialog)!;
    expect(button.parentElement).toBe(dialog);
    await click(button);
    expect(resume).toHaveBeenCalledOnce();
  });

  it('U14 places the viewport veil after both PhoneLayers, at z-index 70', async () => {
    window.history.replaceState(null, '', '#settings-announcements');
    await render(true, <PhoneChrome code={code} view="schedule" announcements={[announcement]} />);
    const layers = [...container.querySelectorAll('[data-phone-layer]')];
    const button = veil()!;
    expect(layers.map((layer) => layer.getAttribute('data-phone-layer'))).toEqual(['設定', '全部公告']);
    expect(button.previousElementSibling).toBe(layers[1]);
    expect(button.parentElement).toBe(container);
    const css = readFileSync('src/app/p/[slug]/phone/phone.module.css', 'utf8');
    expect(css).toMatch(/\.pausedVeil\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*z-index:\s*70;/);
    await click(button);
    expect(resume).toHaveBeenCalledOnce();
  });

  it.each([
    { name: 'page rank order', trigger: 'button[aria-label="比序說明"]', panel: rankOrder, fullscreen: false },
    { name: 'fullscreen rank order', trigger: 'button[aria-label="比序說明"]', panel: rankOrder, fullscreen: true },
    { name: 'tournament share', trigger: 'button[aria-label="分享賽事"]', panel: <TournamentShareButton code={code} name="星芽盃" label="分享賽事" />, fullscreen: false },
    { name: 'round-robin match', trigger: 'td[data-status] button', panel: <PublicCrossTable table={crossTable} stageName="循環" pointsToWin={13} />, fullscreen: false },
  ])('U14c closes $name on pause, restores inert state, and leaves the veil usable', async ({ trigger, panel, fullscreen }) => {
    const children = fullscreen
      ? <RankFullscreen title="排名" onClose={() => {}}>{panel}</RankFullscreen>
      : <>{panel}<PausedVeil /></>;
    await render(false, children);
    const before = [...document.body.querySelectorAll<HTMLElement>('*')]
      .filter((element) => element instanceof HTMLElement)
      .map((element) => [element, element.inert] as const);

    await click(container.querySelector<HTMLElement>(trigger)!);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(before.some(([element, inert]) => inert !== true && element.inert === true)).toBe(true);

    await render(true, children);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    for (const [element, inert] of before) {
      expect(element.isConnected).toBe(true);
      expect(element.inert).toBe(inert);
    }
    const host = fullscreen ? container.querySelector('dialog[open]')! : container;
    const button = veil(host)!;
    expect(button.closest('[inert]')).toBeNull();
    await click(button);
    expect(resume).toHaveBeenCalledOnce();

    await render(false, children);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
