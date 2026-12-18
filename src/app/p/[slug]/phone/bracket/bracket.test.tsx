// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clone, elimination, swissFixture, twoDivisions } from '@participant/__fixtures__/snapshots';
import { parseStageParam, withStageParam } from './bracket-param';
import { MODE_KEY } from './mode-store';
import { all, board, bracket, byLabel, CODE, harness, press, pressText, q, roundRobin } from './test-utils';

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
const show = (...args: Parameters<typeof board>) => h.mount(board(...args));

afterEach(h.cleanup);

const chipLabels = () => all('a', byLabel('組別', bracket())!).map((el) => el.textContent);
const currentChip = () => all('a', byLabel('組別', bracket())!).find((el) => el.getAttribute('aria-current') === 'true')?.textContent;
const stageButtons = () => all('button', byLabel('階段', bracket())!);
const selectedStage = () => byLabel('選擇賽程圖', bracket())?.textContent?.split('・')[0];
const selectStage = async (label: string) => {
  await press(byLabel('選擇賽程圖', bracket()));
  await pressText(label, byLabel('階段', bracket())!);
  expect(q('[role="dialog"]', bracket())).not.toBeNull();
  await press(q('[data-capsule-panel] button[aria-label="完成"]'));
  expect(q('[role="dialog"]', bracket())).toBeNull();
};

describe('stage param', () => {
  it('reads any non-empty value and treats the rest as unset', () => {
    expect([parseStageParam('stage-ko'), parseStageParam(''), parseStageParam(null), parseStageParam(undefined)]).toEqual(['stage-ko', null, null, null]);
  });

  it('writes the param without losing the others', () => {
    expect(withStageParam(`/p/${CODE}?view=bracket&d=2&day=2&info=roster`, 'abc')).toBe(`/p/${CODE}?view=bracket&d=2&day=2&info=roster&stage=abc`);
    expect(withStageParam(`/p/${CODE}?view=bracket&stage=old#x`, 'abc')).toBe(`/p/${CODE}?view=bracket&stage=abc#x`);
    expect(withStageParam(`/p/${CODE}?view=bracket&stage=abc`, null)).toBe(`/p/${CODE}?view=bracket`);
  });
});

describe('flow 1: division chips', () => {
  it('lists the divisions without 全部組別, selects the first one, and follows ?d=', async () => {
    await show(twoDivisions());
    expect(chipLabels()).toEqual(['公開組', '女子組']);
    expect(currentChip()).toBe('公開組');
    expect(all('a', bracket()).some((el) => el.textContent === '全部組別')).toBe(false);
    await h.rerender(board(twoDivisions(), { divisionId: 'div-2' }));
    expect(currentChip()).toBe('女子組');
    await h.rerender(board(twoDivisions(), { divisionId: 'missing' }));
    expect(currentChip()).toBe('公開組');
  });

  it('links every chip to ?d= keeping ?day= and ?info=, and never carries ?stage=', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&day=2&info=roster&stage=stage-ko`);
    await show(twoDivisions());
    expect(all('a', byLabel('組別', bracket())!).map((el) => el.getAttribute('href')))
      .toEqual([`/p/${CODE}?view=bracket&d=1&day=2&info=roster`, `/p/${CODE}?view=bracket&d=2&day=2&info=roster`]);
  });

  it('shows no chips for a single division, and none without chip links', async () => {
    await show(clone(), { chips: true });
    expect(byLabel('組別', bracket())).toBeNull();
    await h.rerender(board(twoDivisions(), { chips: false }));
    expect(byLabel('組別', bracket())).toBeNull();
  });

  it('draws only the chosen division’s charts', async () => {
    await show(twoDivisions());
    expect(selectedStage()).toBe('預賽');
    await press(byLabel('選擇賽程圖', bracket()));
    expect(stageButtons().map((el) => el.textContent)).toEqual(['預賽', '決賽']);
    await h.rerender(board(twoDivisions(), { divisionId: 'div-2' }));
    // 女子組只有一個階段：純標題，沒有 chip。
    expect(byLabel('選擇階段', bracket())).toBeNull();
    expect(byLabel('選擇賽程圖', bracket())).toBeNull();
    expect(bracket().textContent).not.toContain('預賽');
  });
});

describe('flow 2: stage selection', () => {
  it('opens stage chips with › inside the capsule, and defaults to the first unfinished stage', async () => {
    await show(clone());
    await press(byLabel('選擇賽程圖', bracket()));
    expect(stageButtons().map((el) => el.textContent)).toEqual(['預賽', '決賽']);
    expect(all('[aria-hidden="true"]', byLabel('階段', bracket())!).map((el) => el.textContent)).toEqual(['›']);
    expect(selectedStage()).toBe('預賽');
    expect(q('[data-rr-chart]')).not.toBeNull();
  });

  it('omits the capsule when a lone stage has no groups to choose', async () => {
    const lone = clone();
    lone.stages = lone.stages.filter((stage) => stage.id === 'stage-rr');
    lone.matches = lone.matches.filter((match) => match.stageId === 'stage-rr');
    await show(lone);
    expect(byLabel('選擇階段', bracket())).toBeNull();
    expect(byLabel('選擇賽程圖', bracket())).toBeNull();
    expect(bracket().textContent).not.toContain('›');
  });

  it('reads ?stage=, and treats an unknown value as the default', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-ko`);
    await show(clone());
    expect(selectedStage()).toBe('決賽');
    expect(q('[data-rr-chart]')).toBeNull();
    await h.rerender(board(clone(), { divisionId: null }));
    await act(async () => { window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=nope`); });
    await h.rerender(board(clone(), { chips: false }));
    expect(selectedStage()).toBe('預賽');
  });

  it('writes ?stage= when a capsule option is pressed, without a page request, keeping d, day and info', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&d=2&day=2&info=roster`);
    await show(twoDivisions(), { divisionId: 'div-1' });
    const replace = vi.spyOn(window.history, 'replaceState');
    const push = vi.spyOn(window.history, 'pushState');
    await selectStage('決賽');
    expect(selectedStage()).toBe('決賽');
    expect(window.location.search).toBe('?view=bracket&d=2&day=2&info=roster&stage=stage-ko');
    await selectStage('預賽');
    expect(selectedStage()).toBe('預賽');
    expect(window.location.search).toBe('?view=bracket&d=2&day=2&info=roster&stage=stage-rr');
    expect(replace).toHaveBeenCalledTimes(2);
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps the stage after a reload through the URL and drops it for another division', async () => {
    await show(twoDivisions(), { divisionId: 'div-1' });
    await selectStage('決賽');
    await h.unmount();
    await show(twoDivisions(), { divisionId: 'div-1' });
    expect(selectedStage()).toBe('決賽');
    // 換組別的 chip 連結不帶 ?stage=，伺服器重新 render 後網址就沒有它。
    await h.unmount();
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&d=2`);
    await show(twoDivisions(), { divisionId: 'div-2' });
    expect(byLabel('選擇階段', bracket())).toBeNull();
  });

  it('stays on the stage after another tab and back, like the App, but not after a division change', async () => {
    await show(twoDivisions(), { divisionId: 'div-1' });
    await selectStage('決賽');
    // 分頁列的連結不帶 ?stage=。
    await h.unmount();
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&d=1`);
    await show(twoDivisions(), { divisionId: 'div-1' });
    expect(selectedStage()).toBe('決賽');
    await h.unmount();
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&d=2`);
    await show(twoDivisions(), { divisionId: 'div-2' });
    await h.unmount();
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&d=1`);
    await show(twoDivisions(), { divisionId: 'div-1' });
    expect(selectedStage()).toBe('預賽');
  });

  it('lets ?stage= win over the remembered stage, and forgets it for another tournament', async () => {
    await show(clone());
    await selectStage('決賽');
    await h.unmount();
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-rr`);
    await show(clone());
    expect(selectedStage()).toBe('預賽');
    await selectStage('決賽');
    await h.unmount();
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket`);
    const other = clone();
    other.tournament.code = 'other-code';
    await show(other);
    expect(selectedStage()).toBe('預賽');
  });

  it('selects the stage through the wide capsule without a timer', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width: 40rem)', addEventListener() {}, removeEventListener() {} }));
    const timer = vi.spyOn(globalThis, 'setTimeout');
    await show(clone());
    await press(byLabel('選擇賽程圖', bracket()));
    await pressText('決賽', byLabel('階段', bracket())!);
    expect(byLabel('選擇階段', bracket())).toBeNull();
    expect(byLabel('選擇賽程圖', bracket())?.textContent).toBe('決賽');
    expect(timer).not.toHaveBeenCalled();
  });
});

describe('flow 3: what each stage draws', () => {
  it('draws the round-robin chart for a stage with groups', async () => {
    await show(clone());
    expect(q('[data-rr-chart]')).not.toBeNull();
    expect(q('[data-elimination]')).toBeNull();
  });

  it('says 賽程圖尚未產生。 for a round robin without groups, with the stage control still there', async () => {
    const s = clone();
    s.matches = s.matches.filter((match) => match.stageId !== 'stage-rr');
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-rr`);
    await show(s);
    expect(bracket().textContent).toContain('賽程圖尚未產生。');
    expect(q('[data-rr-chart]')).toBeNull();
    expect(byLabel('選擇賽程圖', bracket())).not.toBeNull();
  });

  it('says 賽程圖尚未產生。 for an elimination stage without sections', async () => {
    const s = elimination('single_elim', []);
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-ko`);
    await show(s);
    expect(bracket().textContent).toContain('賽程圖尚未產生。');
    expect(q('[data-elimination]')).toBeNull();
  });

  it('says 賽程圖尚未產生。 when there are no charts at all, and still has the chips', async () => {
    const s = twoDivisions();
    s.stages = [];
    s.matches = [];
    await show(s);
    expect(bracket().textContent).toContain('賽程圖尚未產生。');
    expect(chipLabels()).toEqual(['公開組', '女子組']);
  });

  it('draws the elimination tree for an elimination stage', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-ko`);
    await show(elimination('single_elim', [{ count: 2, label: '4 強' }, { count: 1, label: '決賽' }]));
    expect(q('[data-elimination]')).not.toBeNull();
    expect(all('[data-bracket-match]')).toHaveLength(3);
  });

  it('draws rounds for a Swiss stage', async () => {
    await show(clone(swissFixture));
    expect(byLabel('輪次', bracket())).not.toBeNull();
    expect(q('[data-swiss-chart]')).not.toBeNull();
    expect(q('[data-swiss-match]')).not.toBeNull();
  });

  it('only a chart that fills the screen marks the page as filled', async () => {
    await show(clone());
    expect(bracket().hasAttribute('data-fill')).toBe(true);
    await h.rerender(board(clone(swissFixture)));
    expect(bracket().hasAttribute('data-fill')).toBe(true);
  });
});

describe('flow 4: 圖／表 is remembered in the browser', () => {
  const diagramPressed = () => byLabel('顯示方式', bracket())!.querySelectorAll('button')[0].getAttribute('aria-pressed');
  const tablePressed = () => byLabel('顯示方式', bracket())!.querySelectorAll('button')[1].getAttribute('aria-pressed');

  it('defaults to 圖 under six teams and 表 from six', async () => {
    await show(roundRobin([4]));
    expect([diagramPressed(), tablePressed()]).toEqual(['true', 'false']);
    expect(q('svg[viewBox="-30 0 420 420"]')).not.toBeNull();
    await h.unmount();
    await show(roundRobin([6]));
    expect([diagramPressed(), tablePressed()]).toEqual(['false', 'true']);
    expect(q('[role="table"]')).not.toBeNull();
  });

  it('remembers the choice under the App’s key and reads it back after a reload', async () => {
    await show(roundRobin([4]));
    await pressText('表');
    expect(localStorage.getItem(MODE_KEY)).toBe('table');
    expect(q('[role="table"]')).not.toBeNull();
    await h.unmount();
    await show(roundRobin([4]));
    expect(tablePressed()).toBe('true');
    await pressText('圖');
    expect(localStorage.getItem(MODE_KEY)).toBe('diagram');
    await h.unmount();
    localStorage.setItem(MODE_KEY, 'diagram');
    await show(roundRobin([6]));
    expect(diagramPressed()).toBe('true');
  });

  it('ignores a value it does not know', async () => {
    localStorage.setItem(MODE_KEY, 'bogus');
    await show(roundRobin([4]));
    expect(diagramPressed()).toBe('true');
  });

  it('still works when the browser storage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    await show(roundRobin([6]));
    expect(tablePressed()).toBe('true');
    await pressText('圖');
    expect(diagramPressed()).toBe('true');
    expect(bracket().textContent).toContain('隊伍較多，請切換到「表」');
  });

  it('server output uses the default, and hydrating with a remembered value raises no mismatch', async () => {
    localStorage.setItem(MODE_KEY, 'table');
    const html = renderToString(board(roundRobin([4])));
    expect(html).toContain('viewBox="-30 0 420 420"');
    expect(html).not.toContain('role="table"');
    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => { root = hydrateRoot(container, board(roundRobin([4]))); });
    expect(errors).not.toHaveBeenCalled();
    expect(container.querySelector('[role="table"]')).not.toBeNull();
    await act(async () => root.unmount());
    container.remove();
  });
});

describe('flow 13: the old layout stays out of the way', () => {
  it('the bracket tab draws only the phone content, and no old filter', async () => {
    await show(twoDivisions());
    expect(bracket().hasAttribute('data-phone-bracket')).toBe(true);
    expect(byLabel('賽程圖篩選')).toBeNull();
    expect(q('[id="public-panel-bracket"]')).toBeNull();
  });

  it('the other tabs do not draw it', async () => {
    for (const view of ['now', 'schedule', 'standings', 'info'] as const) {
      await h.unmount();
      await show(clone(), { view });
      expect(q('[data-phone-bracket]')).toBeNull();
    }
  });

  it('phone.module.css hides the old bracket panel and its filter while the phone bracket is on the page', () => {
    const css = readFileSync(join(__dirname, '..', 'phone.module.css'), 'utf8');
    expect(css).toContain(".on:has([data-phone-bracket]) [id='public-panel-bracket'] { display: none; }");
    expect(css).toContain(".on:has([data-phone-bracket]) [aria-label='賽程圖篩選'] { display: none; }");
    expect(css).toContain('.on:has([data-phone-bracket][data-fill]) > footer { display: none; }');
  });
});

describe('the tab bar still selects 賽程圖', () => {
  it('marks 賽程圖 as the current tab', async () => {
    await show(clone());
    const tab = all('[role="tab"]', q('[role="tablist"]')!).find((el) => el.getAttribute('aria-selected') === 'true');
    expect(tab?.textContent).toBe('賽程圖');
  });
});
