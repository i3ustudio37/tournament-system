// @vitest-environment jsdom
import '@/lib/configured-deployment.fixture';
import { SITE_ORIGIN } from '@/lib/public/site';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TournamentShareButton } from '@/components/TournamentShare';
import { FollowList } from '@/app/_home/FollowList';
import { InfoBody } from './InfoBody';
import { clone } from '@participant/__fixtures__/snapshots';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', async () => ({ default: ({ href, children, ...props }: { href: string; children: import('react').ReactNode }) => <a href={href} {...props}>{children}</a> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const name = '夏季公開賽';
const code = '2026-open-k3m9px';
const url = `${SITE_ORIGIN}/p/2026-open-k3m9px`;
async function mount(node: import('react').ReactNode) { host = document.createElement('div'); document.body.append(host); root = createRoot(host); await act(async () => root.render(node)); }
const click = async (text: string) => act(async () => { const el = [...document.querySelectorAll('button')].find(e => e.getAttribute('aria-label') === text || e.textContent === text); expect(el).toBeTruthy(); el!.click(); });
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
it('opens an accessible panel, copies only the code, then restores the label after 1.5 seconds', async () => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await mount(<TournamentShareButton code={code} name={name} />);
  await click(`分享「${name}」`);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(name);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(code);
  expect(document.querySelector('[data-share-qr]')).toBeTruthy();
  expect(document.querySelector('[aria-label="關閉"]')).toBeTruthy();
  await click('複製代碼');
  expect(writeText).toHaveBeenCalledWith(code);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('已複製');
  await act(async () => vi.advanceTimersByTime(1500));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('複製代碼');
});
it('shares exactly the name, newline and canonical URL', async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'share', { configurable: true, value: share });
  await mount(<TournamentShareButton code={code} name={name} />);
  await click(`分享「${name}」`); await click('分享');
  expect(share).toHaveBeenCalledWith({ text: `${name}\n${url}` });
});
it('copies the canonical URL when web sharing is unsupported', async () => {
  Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await mount(<TournamentShareButton code={code} name={name} />);
  await click(`分享「${name}」`); await click('分享');
  expect(writeText).toHaveBeenCalledWith(url);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('已複製');
});
it('hides withdrawn and invalid-code entries and keeps the share button outside the card link', async () => {
  const entry = { code, name, teamIds: [], addedAt: '2026-11-07' };
  const s = clone(); s.tournament.name = name;
  await mount(<FollowList entries={[entry]} live={{ [code]: { status: 'ok', snapshot: s } }} />);
  const button = document.querySelector('button[aria-label^="分享"]');
  expect(button).toBeTruthy(); expect(button!.closest('a')).toBeNull();
  await click(`分享「${name}」`);
  expect(document.querySelector('[role="dialog"]')).toBeTruthy();
  await act(async () => root.render(<FollowList entries={[entry]} live={{ [code]: { status: 'not_found' } }} />));
  expect(document.querySelector('button[aria-label^="分享"]')).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => root.render(<TournamentShareButton code="https://evil.test/p/abcdef" name={name} />));
  expect(document.querySelector('button[aria-label^="分享"]')).toBeNull();
});
it('provides the info-tab share entry beside the section tabs', async () => {
  await mount(<InfoBody snapshot={clone()} />);
  expect(document.querySelector('[aria-label="分享賽事"]')).toBeTruthy();
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(3);
  await click('分享賽事');
  expect(document.querySelector('[role="dialog"]')).toBeTruthy();
});
