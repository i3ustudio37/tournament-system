// @vitest-environment jsdom
import { completeSheetClose } from './test-helpers';
import { readFileSync } from 'node:fs';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyFollows, encodeFollows, FOLLOWS_STORAGE_KEY, followTeam, joinTournament } from '@/lib/public/follows';
import { twoDivisions } from '@participant/__fixtures__/snapshots';
import { BigCapsule, CapsuleButton, ControlRow, FollowOnlyChip, Segmented } from './Capsules';
import { DivisionChips } from './schedule/DivisionChips';
import { divisionsWithFollowed } from './follow-divisions';

vi.mock('../../PublicBoardLink', () => ({ PublicBoardLink: ({ href, children, carryDay: _day, carryInfo: _info, scroll: _scroll, ...props }: { href: string; children: ReactNode; carryDay?: boolean; carryInfo?: boolean; scroll?: boolean }) => { void _day; void _info; void _scroll; return <a href={href} {...props}>{children}</a>; } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
async function mount(node: ReactNode) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(node));
}
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); vi.restoreAllMocks(); localStorage.clear(); });
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent === label)!;
const click = async (label: string) => { await act(async () => button(label).click()); await completeSheetClose(); };
const changed = vi.fn();
it('default capsule selection stays open and the 44 point completion control closes it', async () => {
  const select = vi.fn(), close = vi.fn();
  await mount(<BigCapsule open title="預賽" onClose={close} rows={[{ key: 'stage', label: '階段', value: 'a', onChange: select, options: [{ value: 'b', label: '決賽' }] }]} />);
  await click('決賽');
  expect(select).toHaveBeenCalledWith('b');
  expect(close).not.toHaveBeenCalled();
  expect(button('完成')).toBeDefined();
});
function Demo({ closeOnSelect = true }: { closeOnSelect?: boolean }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('a');
  const [follow, setFollow] = useState(false);
  return <><ControlRow><CapsuleButton label="決賽・A 組" onClick={() => setOpen(true)} expanded={open} dot /><Segmented accessibilityLabel="賽程檢視" options={[{ value: 'a', label: '圖' }, { value: 'b', label: '表' }]} value={value} onChange={setValue} /></ControlRow>
    <FollowOnlyChip value={follow} onChange={setFollow} />
    <BigCapsule open={open} title="決賽・A 組" closeOnSelect={closeOnSelect} onClose={() => setOpen(false)} rows={[{ key: 'stage', label: '階段', value, onChange: (v) => { changed(v); setValue(v); }, options: [{ value: 'a', label: '預賽' }, { value: 'b', label: '決賽', dot: true }] }]} />
  </>;
}
it('小膠囊開啟、藍點、選項立即生效並收回；焦點回到原控制', async () => {
  changed.mockClear(); await mount(<Demo />);
  expect(host.querySelector('[data-testid="follow-dot"]')).not.toBeNull();
  button('決賽・A 組').focus(); await click('決賽・A 組');
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="capsule-dot-stage-b"]')).not.toBeNull();
  await click('決賽'); expect(changed).toHaveBeenCalledWith('b');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(button('決賽・A 組'));
});
it.each(['關閉篩選', '收合決賽・A 組', 'Escape'])('%s 收回大膠囊', async (way) => {
  await mount(<Demo />); await click('決賽・A 組');
  if (way === 'Escape') { await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); await completeSheetClose(); }
  else await click(way);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});
it.each(['關閉篩選', '收合決賽・A 組', 'Escape'])('closeOnSelect=false 可連續選取，%s 才收回', async (way) => {
  changed.mockClear(); await mount(<Demo closeOnSelect={false} />); await click('決賽・A 組');
  await click('決賽');
  expect(changed).toHaveBeenLastCalledWith('b');
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  await click('預賽');
  expect(changed).toHaveBeenLastCalledWith('a');
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  if (way === 'Escape') { await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); await completeSheetClose(); }
  else await click(way);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});
it('分段與追蹤開關更新選中外觀狀態', async () => {
  await mount(<Demo />);
  expect(button('只看追蹤').getAttribute('aria-pressed')).toBe('false');
  await click('只看追蹤'); expect(button('只看追蹤').getAttribute('aria-pressed')).toBe('true');
  await click('只看追蹤'); expect(button('只看追蹤').getAttribute('aria-pressed')).toBe('false');
  await click('表'); expect(button('表').getAttribute('aria-pressed')).toBe('true');
  expect(button('圖').getAttribute('aria-pressed')).toBe('false');
});
it('控制列最多兩顆，浮動狀態共用同組控制', async () => {
  await mount(<ControlRow floating><span>1</span><span>2</span><span>3</span></ControlRow>);
  expect(host.firstElementChild?.children.length).toBe(2);
  expect(host.firstElementChild?.hasAttribute('data-floating')).toBe(true);
});
it('36/32 視覺高度保留，44 點擊範圍及兩種追蹤樣式都有 CSS 規則', () => {
  const css = readFileSync('src/app/p/[slug]/phone/capsules.module.css', 'utf8');
  expect(css).toContain('height: max(100%, var(--tap-min))');
  expect(css).toContain('min-width: var(--tap-min)');
  expect(css).toContain('.small[aria-pressed=\'true\']');
  expect(css).toContain('background: var(--text)');
  expect(css).toContain('background: var(--surface)');
});
it('three tabs share a fixed scrim below the division row', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { top: 73, bottom: this.hasAttribute('data-phone-division-row') ? 130 : 500, left: 0, right: 390, width: 390, height: 100, x: 0, y: 73, toJSON() {} };
  });
  await mount(<div className="public-board"><header data-phone-header /><div data-phone-schedule><div data-phone-division-row /><Demo /></div></div>);
  await click('決賽・A 組');
  const layer = document.querySelector<HTMLElement>('[data-phone-capsule-layer]')!;
  expect(layer.parentElement).toBe(document.body);
  expect(layer.dataset.fixed).toBe('');
  expect(parseFloat(layer.style.getPropertyValue('--capsule-top'))).toBe(146);
});
const hrefs = { all: '/all', divisions: { 'div-1': '/d1', 'div-2': '/d2' } };
function mobile(matches = true) {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
}
it('組別集合包含尚未排賽的追蹤隊伍，無追蹤為空', () => {
  const snapshot = twoDivisions();
  const team = snapshot.teams[0];
  expect([...divisionsWithFollowed(snapshot, new Set([team.id]))]).toEqual([team.divisionId]);
  expect(divisionsWithFollowed(snapshot, new Set())).toEqual(new Set());
  expect(divisionsWithFollowed(snapshot, new Set(['不存在']))).toEqual(new Set());
});
it('組別列選用參數關閉維持原結構；寬版啟用參數也不變', async () => {
  mobile(); await mount(<DivisionChips snapshot={twoDivisions()} divisionId="div-1" hrefs={hrefs} />);
  expect(host.children.length).toBe(1); expect(host.firstElementChild?.tagName).toBe('DIV');
  expect(host.querySelector('[data-edge-hint]')).toBeNull();
  expect(host.querySelector('[data-testid]')).toBeNull();
  mobile(false);
  await act(async () => root.render(<DivisionChips edgeHint dots={new Set(['div-1'])} snapshot={twoDivisions()} divisionId="div-1" hrefs={hrefs} />));
  expect(host.querySelector('[data-edge-hint]')).toBeNull(); expect(host.querySelector('[data-testid]')).toBeNull();
});
it('手機初始捲到選中組別；到底淡出消失，回捲再顯示；全部組別不出藍點', async () => {
  mobile();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(500);
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(80);
  await mount(<DivisionChips edgeHint dots={new Set(['div-1', 'all'])} snapshot={twoDivisions()} divisionId="div-1" hrefs={hrefs} />);
  const row = host.querySelector<HTMLElement>('[data-edge-hint]')!;
  expect(row.scrollLeft).toBe(240);
  expect(host.querySelector('[data-fixed-all] a')?.textContent).toBe('全部組別');
  expect(row.textContent).not.toContain('全部組別');
  expect(host.querySelector('[data-testid="chip-edge-hint"]')).not.toBeNull();
  expect(host.querySelectorAll('[data-testid^="chip-dot-"]').length).toBe(1);
  expect(host.querySelector('[data-testid="chip-dot-div-1"]')).not.toBeNull();
  await act(async () => { row.scrollLeft = 300; row.dispatchEvent(new Event('scroll')); });
  expect(host.querySelector('[data-testid="chip-edge-hint"]')).toBeNull();
  await act(async () => { row.scrollLeft = 0; row.dispatchEvent(new Event('scroll')); });
  expect(host.querySelector('[data-testid="chip-edge-hint"]')).not.toBeNull();
});
it('未超出寬度時不畫淡出', async () => {
  mobile();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(500);
  await mount(<DivisionChips edgeHint snapshot={twoDivisions()} divisionId={null} hrefs={hrefs} />);
  expect(host.querySelector('[data-testid="chip-edge-hint"]')).toBeNull();
});

it('dots 關閉時不讀取追蹤儲存；開啟時從既有追蹤算出組別藍點', async () => {
  mobile();
  const snapshot = twoDivisions();
  const { code, name } = snapshot.tournament;
  snapshot.teams[0].id = '5f1d6b2a-0000-4000-8000-000000000001';
  const state = followTeam(joinTournament(emptyFollows(), code, name).state, code, name,
    snapshot.teams[0].id, snapshot.teams.map((team) => team.id)).state;
  localStorage.setItem(FOLLOWS_STORAGE_KEY, encodeFollows(state));
  const read = vi.spyOn(Storage.prototype, 'getItem');
  await mount(<DivisionChips edgeHint snapshot={snapshot} divisionId="div-1" hrefs={hrefs} />);
  expect(read).not.toHaveBeenCalled();
  await act(async () => root.render(<DivisionChips edgeHint dots snapshot={snapshot} divisionId="div-1" hrefs={hrefs} />));
  expect(read).toHaveBeenCalledWith(FOLLOWS_STORAGE_KEY);
  expect(host.querySelector('[data-testid="chip-dot-div-1"]')).not.toBeNull();
});

it('waits 120ms for the reduced-motion capsule fade before closing', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const close = vi.fn();
  try {
    await mount(<BigCapsule open title="預賽" onClose={close} rows={[]} />);
    await act(async () => button('完成').click());
    await act(async () => vi.advanceTimersByTime(119));
    expect(close).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
