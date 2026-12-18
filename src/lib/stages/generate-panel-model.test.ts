import { specimen } from '@/app/style-check/organizer-v2/schedule-step/fixtures';
import { describe, expect, it } from 'vitest';

import {
  OVERVIEW_TAB,
  activeTab,
  adviceLinkLabel,
  adviceResult,
  generateConfirm,
  generatedLine,
  divisionIsClear,
  missingSummary,
  openCheckCount,
  overviewRow,
  panelBar,
  panelTabs,
  scheduleAdviceLines,
  scheduleGenerationSuccess,
  schedulePanelModel,
  scheduleRegenerateConfirm,
  scheduleViewLinks,
  type PanelBarInput,
} from './generate-panel-model';
import { buildGenerateReadiness, type DivisionReadiness, type GenerateReadiness } from './generate-readiness';
import type { DivisionGenerationStatus } from './generation-status';
import type { AdviceItem } from './schedule-advice';
import { threeDivisionEvent, teamsOf } from './trial-fixtures';

function readinessOf(options: { dayEndMinute?: number; emptyC?: boolean } = {}): GenerateReadiness {
  const event = threeDivisionEvent({ dayEndMinute: options.dayEndMinute });
  return buildGenerateReadiness({
    schedule: event.schedule,
    teams: event.divisions.flatMap((entry) =>
      teamsOf(options.emptyC && entry.division.id === 'C' ? 0 : entry.roster.length, entry.division.divisionOrder)
        .map((team) => ({ ...team, divisionId: entry.division.id }))),
    stages: event.stages.filter((stage) => !(options.emptyC && stage.divisionId === 'C')),
  });
}

const dates = ['2026-08-15'];

describe('panelTabs', () => {
  it('starts with 總覽 n/N and has one tab per division, marked by whether it is clear', () => {
    const readiness = readinessOf({ emptyC: true });
    const tabs = panelTabs(readiness);
    expect(tabs[0]).toEqual({ value: OVERVIEW_TAB, label: '總覽 2/3' });
    expect(tabs.slice(1).map((tab) => [tab.label, tab.icon])).toEqual([
      ['公開組', 'circle-check'],
      ['樂活組', 'circle-check'],
      ['女子組', 'triangle-alert'],
    ]);
  });

  it('falls back to the overview when the active division is gone', () => {
    const readiness = readinessOf();
    expect(activeTab(readiness, 'A')).toBe('A');
    expect(activeTab(readiness, 'deleted')).toBe(OVERVIEW_TAB);
  });
});

describe('overview rows', () => {
  it('shows teams, stages, matches, courts and the estimated time for a clear division', () => {
    const [a] = readinessOf().divisions;
    expect(divisionIsClear(a)).toBe(true);
    const row = overviewRow(a, dates);
    expect(row.summary).toMatch(/^18 隊 · 2 個階段 · \d+ 場 · 8 面場地$/);
    expect(row.time).toMatch(/^預計 08:00–\d{2}:\d{2} · 時間足夠$/);
    expect(row.tone).toBe('ok');
  });

  it('says an unready division cannot be trialled, and lists what it lacks', () => {
    const c = readinessOf({ emptyC: true }).divisions[2];
    const row = overviewRow(c, dates);
    expect(row).toMatchObject({ clear: false, tone: 'wait', time: '尚未就緒，無法試排' });
    expect(missingSummary(c)).toBe('女子組尚缺：隊伍（0 隊）、賽制（0 個階段）');
    expect(openCheckCount(c)).toBe(2);
  });

  it('shows how many matches do not fit', () => {
    const readiness = readinessOf({ dayEndMinute: 16 * 60 });
    const row = overviewRow(readiness.divisions.find((division) => division.fit.state === 'unplaced')!, dates);
    expect(row.tone).toBe('warn');
    expect(row.time).toMatch(/^\d+ 場排不進比賽時間$/);
  });
});

function withStates(
  readiness: GenerateReadiness,
  states: Record<string, DivisionGenerationStatus['state']>,
  extra: Record<string, Partial<DivisionGenerationStatus>> = {},
): GenerateReadiness {
  return {
    ...readiness,
    divisions: readiness.divisions.map((division) => ({
      ...division,
      generation: {
        state: states[division.id] ?? 'ready', partial: false, checksFailed: false, ...extra[division.id],
      },
    })),
  };
}

describe('panelBar (plan §5 table)', () => {
  const input = (readiness: GenerateReadiness, patch: Partial<PanelBarInput> = {}): PanelBarInput => ({
    readiness, isPublished: false, hasMatches: false, matchCount: null, pending: false, blockedReason: null, ...patch,
  });
  const all = readinessOf();

  it('G=0, R>0, U=0: the current wording and one generate button', () => {
    const bar = panelBar(input(all));
    expect(bar).toMatchObject({ kind: 'generate_all', status: '所有組別都準備好了，可以產生整場賽程。', tone: 'saved', secondary: null });
    expect(bar.primary).toMatchObject({ label: '產生整場賽程', action: { type: 'generate', mode: 'ready' }, disabled: false, variant: 'primary' });
  });

  it('G=0, R>0, U>0: names the unready division and generates the ready ones', () => {
    const bar = panelBar(input(withStates(all, { C: 'unready' })));
    expect(bar.kind).toBe('generate_ready');
    expect(bar.status).toBe('女子組尚未就緒，可以先產生另外 2 組；女子組之後補齊，會排進剩下的空檔');
    expect(bar.primary).toMatchObject({ label: '產生公開組、樂活組賽程', action: { type: 'generate', mode: 'ready' } });
    expect(bar.secondary).toBeNull();
  });

  it('G=0, R=0: a disabled 產生賽程', () => {
    const bar = panelBar(input(withStates(all, { A: 'unready', B: 'unready', C: 'unready' })));
    expect(bar.status).toBe('還沒有組別可以產生賽程，請先補齊檢查清單');
    expect(bar.primary).toMatchObject({ label: '產生賽程', disabled: true });
  });

  it('G>0, R>0: fills the gaps, with 全部重新產生 as the second button', () => {
    const bar = panelBar(input(withStates(all, { A: 'generated', B: 'generated', C: 'ready' }), { hasMatches: true }));
    expect(bar.status).toBe('公開組、樂活組已有賽程；女子組會排進剩下的空檔，不會移動已排好的場次');
    expect(bar.primary).toMatchObject({ label: '把女子組補進空檔', action: { type: 'generate', mode: 'ready' }, variant: 'primary' });
    expect(bar.secondary).toMatchObject({ label: '全部重新產生', action: { type: 'generate', mode: 'all' }, variant: 'secondary' });
  });

  it('G>0, R=0, U>0: goes to fix the unready division; the second button regenerates', () => {
    const bar = panelBar(input(withStates(all, { A: 'generated', B: 'generated', C: 'unready' }), { hasMatches: true }));
    expect(bar.status).toBe('公開組、樂活組已有賽程；女子組補齊後可以補進空檔（發布前每個組別都要有賽程）');
    expect(bar.primary).toMatchObject({ label: '前往補齊女子組 →', action: { type: 'fix_unready' }, disabled: false });
    expect(bar.secondary).toMatchObject({ label: '重新產生已排好的組別', action: { type: 'generate', mode: 'all' } });
  });

  it('G>0, R=0, U=0: 重新產生, quiet, with the match count after a run', () => {
    const readiness = withStates(all, { A: 'generated', B: 'generated', C: 'generated' });
    const bar = panelBar(input(readiness, { hasMatches: true, matchCount: 111 }));
    expect(bar).toMatchObject({ kind: 'regenerate', status: '賽程已產生 · 共 111 場', secondary: null });
    expect(bar.primary).toMatchObject({ label: '重新產生', action: { type: 'generate', mode: 'all' }, variant: 'secondary' });
    expect(panelBar(input(readiness, { hasMatches: true })).status).toBe('賽程已產生');
  });

  it('published: locked, nothing can be pressed', () => {
    const bar = panelBar(input(withStates(all, { A: 'generated', B: 'generated', C: 'generated' }), { isPublished: true, hasMatches: true }));
    expect(bar).toMatchObject({ kind: 'published', status: '已發布，設定已鎖定', tone: 'saved' });
    expect(bar.primary.disabled).toBe(true);
  });

  it('a match in progress replaces the sentence and blocks generating, but not the way to fix', () => {
    const reason = '有正在進行的比賽，請先完成計分後再重新產生。';
    const fill = panelBar(input(withStates(all, { A: 'generated', B: 'generated', C: 'ready' }), { hasMatches: true, blockedReason: reason }));
    expect(fill.status).toBe(reason);
    expect(fill.primary.disabled).toBe(true);
    expect(fill.secondary?.disabled).toBe(true);
    const fix = panelBar(input(withStates(all, { A: 'generated', B: 'generated', C: 'unready' }), { hasMatches: true, blockedReason: reason }));
    expect(fix.primary.disabled).toBe(false);
    expect(fix.secondary?.disabled).toBe(true);
  });

  it('a generation error that is not about results does not disable the buttons (the action explains it)', () => {
    const bar = panelBar(input(all, { blockedReason: '公開組有 8 場排不進比賽時間。' }));
    expect(bar.primary.disabled).toBe(false);
  });

  it('pending disables every button', () => {
    const bar = panelBar(input(withStates(all, { A: 'generated', B: 'generated', C: 'ready' }), { pending: true, hasMatches: true }));
    expect([bar.primary.disabled, bar.secondary?.disabled]).toEqual([true, true]);
  });
});

describe('generateConfirm', () => {
  const all = readinessOf();
  const label = '把女子組補進空檔';

  it('asks nothing for the first generation', () => {
    expect(generateConfirm('ready', { readiness: all, hasMatches: false, label })).toBeNull();
  });

  it('fill-gaps: kept divisions keep time and court, match numbers renumber, reprint', () => {
    const readiness = withStates(all, { A: 'generated', B: 'generated', C: 'ready' });
    const confirm = generateConfirm('ready', { readiness, hasMatches: true, label })!;
    expect(confirm.impacts).toEqual([
      '已排好的組別時間與場地不變',
      '所有未開始場次的場次號會依時間重新編號，之前列印的賽程表需要重印',
    ]);
    expect(confirm.confirmLabel).toBe('補進空檔');
  });

  it('all: kept divisions are redone, unready ones are not touched', () => {
    const readiness = withStates(all, { A: 'generated', B: 'generated', C: 'unready' });
    const confirm = generateConfirm('all', { readiness, hasMatches: true, label: '重新產生已排好的組別' })!;
    expect(confirm.impacts).toEqual(['已排好的組別也會重排，場次編號會重編', '尚未準備好的組別不受影響']);
    expect(confirm.title).toBe('重新產生已排好的組別');
  });

  it('a partly generated division alone is redone whole, with its own wording', () => {
    const readiness = withStates(all, { A: 'ready' }, { A: { partial: true, firstMissingStageNo: 2 } });
    const confirm = generateConfirm('ready', { readiness, hasMatches: true, label: '產生賽程' })!;
    expect(confirm.body).toContain('整個重新產生');
    expect(confirm.impacts.join()).not.toContain('場次號');
  });

  it('warns about renumbering when an unready partly generated division keeps its matches', () => {
    const readiness = withStates(all, { A: 'ready', B: 'unready' }, {
      A: { partial: true, firstMissingStageNo: 2 },
      B: { partial: true, firstMissingStageNo: 2 },
    });
    const confirm = generateConfirm('ready', { readiness, hasMatches: true, label: '產生賽程' })!;
    expect(confirm.impacts.join()).toContain('場次號會依時間重新編號');
  });
});

describe('overview rows by generation state', () => {
  const base = readinessOf();

  it('generated: the real time range and 已產生', () => {
    const readiness = withStates(base, { A: 'generated' });
    const row = overviewRow(readiness.divisions[0], dates);
    expect(row.time).toMatch(/^08:00–\d{2}:\d{2} · 已產生$/);
    expect(row).toMatchObject({ clear: true, tone: 'ok', note: null });
    expect(generatedLine(readiness.divisions[0], dates)).toMatch(/^已有 \d+ 場賽程（08:00–\d{2}:\d{2}）$/);
    expect(generatedLine(readiness.divisions[1], dates)).toBeNull();
  });

  it('ready: the trial estimate; unready: cannot be trialled', () => {
    expect(overviewRow(base.divisions[0], dates).time).toMatch(/^預計 /);
    const unready = readinessOf({ emptyC: true }).divisions[2];
    expect(overviewRow(unready, dates).time).toBe('尚未就緒，無法試排');
  });

  it('partly generated is yellow and names the first stage without matches', () => {
    const readiness = withStates(base, {}, { A: { partial: true, firstMissingStageNo: 2 } });
    const row = overviewRow(readiness.divisions[0], dates);
    expect(row).toMatchObject({ clear: false, tone: 'warn', note: '第 2 階段起沒有賽程，需要重新產生這個組別' });
    expect(divisionIsClear(readiness.divisions[0])).toBe(false);
    expect(panelTabs(readiness)[1].icon).toBe('triangle-alert');
  });

  it('generated with failing checks is yellow and says what is missing', () => {
    const unready = readinessOf({ emptyC: true }).divisions[2];
    const failing: DivisionReadiness = {
      ...unready, generation: { state: 'generated', partial: false, checksFailed: true },
      fit: readinessOf().divisions[0].fit,
    };
    const row = overviewRow(failing, dates);
    expect(row).toMatchObject({ clear: false, tone: 'warn', note: '女子組尚缺：隊伍（0 隊）、賽制（0 個階段）' });
    expect(row.time).toMatch(/已產生$/);
  });
});

describe('advice wording', () => {
  const item = (patch: Partial<AdviceItem>): AdviceItem => ({
    kind: 'extend_end', title: 't', why: 'w', feasible: true,
    predictedEnd: { dayIndex: 0, minute: 20 * 60, date: '2026-10-10' },
    stillUnplaced: null, ineffectiveReason: null, link: 'resources', ...patch,
  });

  it('states the predicted end, with the date for later days', () => {
    expect(adviceResult(item({}), false)).toBe('預計 20:00 結束');
    expect(adviceResult(item({ predictedEnd: { dayIndex: 1, minute: 11 * 60 + 50, date: '2026-10-11' } }), true))
      .toBe('預計 10/11 11:50 結束');
  });

  it('states what is still unplaced for the greyed-out row', () => {
    expect(adviceResult(item({ kind: 'add_courts', feasible: false, predictedEnd: null, stillUnplaced: 8 }), false))
      .toBe('仍有 8 場排不進');
  });

  it('labels each link by where it goes', () => {
    expect(adviceLinkLabel(item({ kind: 'use_days', link: 'division-allocation' }))).toBe('修改組別分配 →');
    expect(adviceLinkLabel(item({ kind: 'extend_end' }))).toBe('修改比賽日 →');
    expect(adviceLinkLabel(item({ kind: 'shorten_time', link: 'stages' }))).toBe('前往賽制設定 →');
    expect(adviceLinkLabel(item({ kind: 'add_courts' }))).toBe('修改場地 →');
  });
});
describe('schedule step actions', () => {
  const model = (state: string, isPublished = false) => {
    const { overview, selectedId } = specimen(state);
    return schedulePanelModel(overview, 't1', selectedId, { isPublished });
  };

  it('generates every ready division and names only the remaining batch targets', () => {
    expect(model('all').primary).toEqual({
      label: '產生全部', command: { mode: 'ready' }, disabled: false, regenerate: false,
    });
    expect(model('all').regenerate).toBeNull();
    expect(model('partial').footer).toBe('公開組 已產生 · 會產生 全齡組、U13');
    expect(model('partial').regenerate).toMatchObject({ label: '全部重新產生', command: { mode: 'all' } });
    expect(model('partial').rowButtons[0]).toMatchObject({ label: '重新產生', command: { divisionId: '1' } });
    expect(model('partial').rowButtons[1]).toMatchObject({ label: '產生', command: { divisionId: '2' } });
  });

  it('still sends a ready overflowing division to generation', () => {
    expect(model('over').footer).toBe('U13 會排不完');
    expect(model('over').rowButtons[2]).toMatchObject({ command: { divisionId: '3' }, disabled: false });
  });

  it('picks single-division generation, regeneration and the next step', () => {
    expect(model('one-new').primary).toMatchObject({ label: '產生全齡組', command: { divisionId: '2' } });
    expect(model('one-new').footer).toBe('先產生的組別會先佔用時段');
    expect(model('one').regenerate).toMatchObject({ label: '重新產生公開組', command: { divisionId: '1' } });
    expect(model('one').next).toMatchObject({ label: '全齡組', href: '/t/t1?step=generate&d=2' });
  });

  it('advances from the last division to publication with a link to unfinished work', () => {
    expect(model('last').next).toEqual({
      href: '/t/t1/publish', label: '發布', isLastDivision: true,
      incompleteHint: { href: '/t/t1?step=generate&d=2', label: '全齡組尚未產生' },
    });
  });

  it('disables all generation actions after publication', () => {
    const all = model('partial', true);
    expect(all.primary?.disabled).toBe(true);
    expect(all.regenerate?.disabled).toBe(true);
    expect(all.rowButtons.every(entry => entry.disabled)).toBe(true);
    expect(model('one-new', true).primary?.disabled).toBe(true);
    expect(model('one', true).regenerate?.disabled).toBe(true);
  });

  it('uses level 1 at zero and provides the level 2 checkbox for both regeneration targets', () => {
    const { overview } = specimen('one');
    expect(scheduleRegenerateConfirm(overview, { mode: 'all' }, { adjustedMatchCount: 0, lockedMatchCount: 0 }))
      .toMatchObject({ level: 1, confirmLabel: '全部重新產生' });
    expect(scheduleRegenerateConfirm(overview, { mode: 'all' }, { adjustedMatchCount: 1, lockedMatchCount: 2 }))
      .toMatchObject({ level: 2, checkLabel: '我了解 1 場已調整的會被蓋掉' });
    expect(scheduleRegenerateConfirm(overview, { divisionId: '1' }, { adjustedMatchCount: 2, lockedMatchCount: 8 }))
      .toMatchObject({ level: 2, title: '重新產生公開組', checkLabel: '我了解 2 場已調整的會被蓋掉' });
  });

  it('names only the divisions from this generation and uses the existing list rule', () => {
    const { overview } = specimen('one');
    const divisions = [...overview.divisions, { id: '4', name: '女子組' }];
    expect(scheduleGenerationSuccess(divisions, ['2'], 28)).toBe('已產生全齡組，共 28 場');
    expect(scheduleGenerationSuccess(divisions, ['1', '2', '3'], 129)).toBe('已產生 公開組、全齡組、U13，共 129 場');
    expect(scheduleGenerationSuccess(divisions, ['1', '2', '3', '4'], 138)).toBe('已產生 公開組等 4 組，共 138 場');
  });

  it('opens the all-division schedule from the summary and keeps the schedule tab active for lists', () => {
    expect(scheduleViewLinks('t1', null)).toEqual([
      { href: '/t/t1?step=generate', label: '摘要', active: true },
      { href: '/t/t1?step=generate&view=table', label: '賽程表', active: false },
    ]);
    expect(scheduleViewLinks('t1', null, 'list').map(link => link.active)).toEqual([false, true]);
  });

  it('builds group-specific view and advice links', () => {
    const division = specimen('one-new').overview.divisions[1];
    expect(scheduleViewLinks('t1', division).map(link => link.href)).toEqual([
      '/t/t1?step=generate&d=2', '/t/t1?step=generate&d=2&view=table', '/t/t1?step=generate&d=2&view=bracket',
    ]);
    expect(scheduleAdviceLines('t1', division, [
      { kind: 'add_courts', title: '新增場地', why: '', feasible: true, predictedEnd: null, stillUnplaced: null, ineffectiveReason: null, link: 'resources' },
      { kind: 'add_courts', title: '分配場地', why: '', feasible: true, predictedEnd: null, stillUnplaced: null, ineffectiveReason: null, link: 'division-allocation' },
      { kind: 'add_courts', title: '修改賽制', why: '', feasible: true, predictedEnd: null, stillUnplaced: null, ineffectiveReason: null, link: 'stages' },
    ], true).map(link => link.href)).toEqual([
      '/t/t1?step=resources', '/t/t1?step=divisions&d=2', '/t/t1?step=stages&d=2', '#schedule-policy',
    ]);
    expect(scheduleAdviceLines('t1', division, [], false)[0].href).toBe('/t/t1?step=generate#schedule-policy');
  });
});
