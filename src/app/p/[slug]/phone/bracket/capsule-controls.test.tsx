// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clone, elimination } from '@participant/__fixtures__/snapshots';
import { MODE_KEY } from './mode-store';
import { all, board, bracket, byLabel, CODE, follow, harness, press, pressText, q, roundRobin, uuid } from './test-utils';

const chrome = vi.hoisted(() => ({ collapsed: false }));
vi.mock('../PhoneChrome', async (original) => ({
  ...await original<typeof import('../PhoneChrome')>(),
  usePhoneChrome: () => ({ collapsed: chrome.collapsed }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => `/p/${CODE}`,
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(async () => { chrome.collapsed = false; await h.cleanup(); });
const capsule = () => byLabel('選擇賽程圖', bracket())!;
const open = () => { capsule().focus(); return press(capsule()); };
const dialog = () => q('[role="dialog"]', bracket());

describe('S3b phone bracket capsules', () => {
  it('places the capsule and segmented switch together, opens stage/group rows with arrows, and applies a pick immediately', async () => {
    const snapshot = roundRobin([4, 4]);
    follow(snapshot, uuid(5));
    await h.mount(board(snapshot));
    const controls = q('[data-bracket-controls]')!;
    expect(all('button', controls).map((button) => button.textContent)).toEqual(['圖', '表', '預賽・B 組']);
    expect(q('[data-testid="follow-dot"]', capsule())).not.toBeNull();
    expect(byLabel('分組', bracket())).toBeNull();
    await open();
    expect(all('[role="group"]', dialog()!).map((row) => row.getAttribute('aria-label'))).toEqual(['階段', '組']);
    expect(byLabel('階段', dialog()!)!.textContent).toBe('預賽›決賽');
    expect(all('button', byLabel('組', dialog()!)!).map((button) => button.textContent)).toEqual(['B 組', 'A 組']);
    await pressText('A 組', dialog()!);
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(dialog()).toBeNull();
    expect(capsule().textContent).toBe('預賽・A 組');
    expect(q('[data-testid="follow-dot"]', capsule())).toBeNull();
    await open();
    await pressText('決賽', byLabel('階段', dialog()!)!);
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(dialog()).toBeNull();
    expect(q('[data-elimination]')).not.toBeNull();
    expect(window.location.search).toContain('stage=stage-ko');
  });

  it('switches winners/losers directly and preserves that region when choosing another group', async () => {
    const snapshot = elimination('group_double_elim', [
      { group: 1, count: 1, label: '勝部第 1 輪' }, { group: 1, region: 'losers', count: 1, label: '敗部第 1 輪' },
      { group: 2, count: 1, label: '勝部第 1 輪' }, { group: 2, region: 'losers', count: 1, label: '敗部第 1 輪' },
    ]);
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-ko`);
    await h.mount(board(snapshot));
    await pressText('敗部', byLabel('區域', bracket())!);
    expect(q('[data-bracket-match="ko-2"]')).not.toBeNull();
    await open();
    await pressText('第 2 組', dialog()!);
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(dialog()).toBeNull();
    expect(q('[data-bracket-match="ko-4"]')).not.toBeNull();
    expect(byLabel('區域', bracket())!.querySelector('[aria-pressed="true"]')!.textContent).toBe('敗部');
  });

  it('includes the grand final at the end of both mobile double-elimination trees', async () => {
    const snapshot = elimination('double_elim', [
      { count: 1, label: '勝部決賽' }, { region: 'losers', count: 1, label: '敗部決賽' },
      { region: 'grand_final', count: 1, label: '冠軍賽' },
    ]);
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-ko`);
    await h.mount(board(snapshot));
    expect(all('button', byLabel('區域', bracket())!).map((button) => button.textContent)).toEqual(['勝部', '敗部']);
    await pressText('敗部', byLabel('區域', bracket())!);
    expect(q('[data-bracket-match="ko-3"]')).not.toBeNull();
  });

  it('restores the selected stage from the URL and diagram/table from the existing store after remount', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&d=1&day=2&info=roster#round`);
    await h.mount(board(clone()));
    await pressText('表', byLabel('顯示方式', bracket())!);
    await open();
    await pressText('決賽', dialog()!);
    expect(window.location.search).toBe('?view=bracket&d=1&day=2&info=roster&stage=stage-ko');
    expect(window.location.hash).toBe('#round');
    await h.unmount();
    await h.mount(board(clone()));
    expect(capsule().textContent).toBe('決賽');
    await open();
    await pressText('預賽', dialog()!);
    expect(localStorage.getItem(MODE_KEY)).toBe('table');
    expect(byLabel('顯示方式', bracket())!.querySelector('[aria-pressed="true"]')!.textContent).toBe('表');
  });

  it('floats the same controls while keeping a spacer and insetting elimination round headings', async () => {
    chrome.collapsed = true;
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-ko`);
    await h.mount(board(elimination('single_elim', [{ count: 4, label: '8 強' }, { count: 2, label: '4 強' }, { count: 1, label: '決賽' }])));
    expect(q('[data-bracket-controls][data-floating]')).not.toBeNull();
    expect(q('[data-bracket-tree][data-controls-floating]')).not.toBeNull();
    await open();
    expect(dialog()).not.toBeNull();
    expect(q('[data-phone-capsule-layer]')).not.toBeNull();
    chrome.collapsed = false;
    await h.rerender(board(elimination('single_elim', [{ count: 4, label: '8 強' }, { count: 2, label: '4 強' }, { count: 1, label: '決賽' }])));
    expect(q('[data-phone-capsule-layer]')).not.toBeNull();
    await press(byLabel('關閉篩選', bracket()));
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(capsule());
    chrome.collapsed = true;
    await open();
    await pressText('預賽', dialog()!);
    expect(q('[data-bracket-controls]')).not.toBeNull();
    expect(dialog()).not.toBeNull();
    expect(q('[data-rr-card] [class*="cardHead"]')).not.toBeNull();
  });

  it('keeps wide capsule controls in their own row with collapsed chrome', async () => {
    chrome.collapsed = true;
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width: 40rem)', addEventListener() {}, removeEventListener() {} }));
    await h.mount(board(roundRobin([4, 4])));
    expect(byLabel('選擇階段', bracket())).toBeNull();
    expect(byLabel('選擇賽程圖', bracket())).not.toBeNull();
    expect(q('[data-bracket-controls]')?.hasAttribute('data-floating')).toBe(false);
    expect(q('[data-rr-groups]')).not.toBeNull();
  });
});
