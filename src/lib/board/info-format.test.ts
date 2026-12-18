// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { InfoTab } from '@/app/(board)/board/[id]/InfoTab';
import { InfoFormat } from '@/app/(board)/board/[id]/InfoFormat';
import { NEW_SWISS_ORDER_RULE } from '@/lib/engine/tiebreak-order';
import { fixtureBracketBoard } from '@/lib/public/contract-fixture-bracket';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { FIXTURE_STAGES } from '@/lib/public/contract-fixture';
import { EMPTY_REGISTRATION } from '@/lib/rules/organizer-input';
import { tiebreakWords } from '@/lib/stages/ranking-text';
import type { StageRecord } from '@/lib/stages/types';
import { buildBoardFormat } from './format-model';
import { organizerFixture } from './ops-fixture';
import { toBoardPublicSnapshot } from './public-shape';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('B4 renders only the custom v3 bye score next to the forfeit score in InfoFormat', async () => {
  const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
  const [stage] = snapshot.stages;
  const config: StageRecord['config'] = { ...stage.config, tiebreakRule: NEW_SWISS_ORDER_RULE, forfeitWinScore: 11 };
  stage.config = config;
  const publicSnapshot = toBoardPublicSnapshot(snapshot, ops);
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = async (overrides: Partial<StageRecord['config']>) => {
    stage.config = { ...config, ...overrides };
    const format = buildBoardFormat(snapshot, publicSnapshot);
    await act(async () => root.render(createElement(InfoFormat, { format, division: '' })));
    return { format, facts: [...host.querySelectorAll('[data-stage-fact]')].map((row) => row.textContent) };
  };

  try {
    const defaults = await render({});
    const custom = await render({ byeLoseScore: 5 });
    expect(custom.format.byeScores[stage.id]).toEqual({ label: '輪空比分', value: '得分 13、失分 5' });
    const forfeit = custom.facts.indexOf('棄權比分勝方 11 分、棄權方 0 分');
    expect(forfeit).toBeGreaterThanOrEqual(0);
    expect(custom.facts[forfeit + 1]).toBe('輪空比分得分 13、失分 5');
    expect(custom.facts.filter((fact) => !fact?.startsWith('輪空比分'))).toEqual(defaults.facts);
    const old = await render({ byeLoseScore: 5, tiebreakRule: 'swiss-v2:ow.oow.pd;self=virtual;opp=full' });
    expect(old.format.byeScores[stage.id]).toBeUndefined();
    expect(old.facts).toEqual(defaults.facts);
  } finally {
    await act(async () => root.unmount());
  }
});

it('shows the public stage fields and filters stages and eligibility together', async () => {
  const { snapshot, ops } = organizerFixture(fixtureBracketBoard());
  const groupedSource = snapshot.stages.find(({ format }) => format === 'group_double_elim')!;
  const singleSource = snapshot.stages.find(({ format }) => format === 'single_elim')!;
  const replaced = snapshot.stages.find(({ format }) => format === 'double_elim')!;
  const grouped: StageRecord = {
    ...groupedSource,
    config: { ...groupedSource.config, pointsToWin: 11, time: { mode: 'timed', minutes: 35, extraEnds: 2, bufferMinutes: 5 } },
  };
  const single: StageRecord = {
    ...singleSource,
    config: { ...singleSource.config, time: { mode: 'ends', endsLimit: 7, minutesPerEnd: 5, bufferMinutes: 5 } },
  };
  const league: StageRecord = {
    ...FIXTURE_STAGES[0], divisionId: replaced.divisionId,
    config: {
      ...FIXTURE_STAGES[0].config,
      allowDraws: true, tiebreakRule: 'ratio-v1', pointsToWin: 9,
      time: { mode: 'timed', minutes: 25, extraEnds: 0, bufferMinutes: 5 },
    },
  };
  snapshot.stages = [grouped, single, league];
  snapshot.matches = snapshot.matches.filter(({ stageId }) => stageId !== replaced.id && stageId !== single.id);
  ops.entries = ops.entries.filter(({ stageId }) => stageId !== replaced.id && stageId !== single.id);
  snapshot.schedule.divisions = snapshot.schedule.divisions.map((division, index) => ({
    ...division,
    details: { teamCap: 8 + index, playFormat: null, playFormatCustom: null, targetDistanceMin: null, targetDistanceMax: null },
  }));
  const publicSnapshot = toBoardPublicSnapshot(snapshot, ops);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (division = '') => act(async () => root.render(createElement(InfoTab, {
    division,
    info: {
      teams: [], pages: {}, awards: [],
      format: buildBoardFormat(snapshot, publicSnapshot),
    },
  })));
  const stages = () => [...host.querySelectorAll<HTMLElement>('[data-info-stage]')];
  const stage = (id: string) => stages().find((el) => el.dataset.infoStage === id)!;
  const metrics = (id: string) => [...stage(id).querySelectorAll('[data-stage-metric]')].map((el) => el.textContent);

  try {
    await render();
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('nav button')];
    expect(buttons.map((button) => button.textContent)).toEqual(['隊伍', '成績總表', '賽制', '操作紀錄']);
    await act(async () => buttons[2].click());
    await render();
    expect(new URLSearchParams(window.location.search).get('view')).toBe('format');
    expect(stages()).toHaveLength(3);
    expect(host.querySelector('[data-info-rules]')).toBeNull();

    expect(stage(grouped.id).textContent).toContain('分組雙敗');
    expect(metrics(grouped.id)).toEqual(['分數11 分', '時間35 分鐘', '時間到再打 2 局', '同分加賽一局']);
    expect(stage(single.id).textContent).toContain('單敗淘汰');
    expect(metrics(single.id)).toEqual(['分數13 分', '局數7 局', '局數到得分高者勝', '同分加賽一局']);
    expect(stage(single.id).querySelector('[data-stage-fact]')?.textContent).toBe('名次取 4 名');
    expect(stage(grouped.id).textContent).not.toContain('名次');
    expect(stage(league.id).textContent).toContain('循環');
    expect(metrics(league.id)).toEqual(['分數9 分', '時間25 分鐘', '時間到得分高者勝', '同分平手']);
    expect(stage(league.id).textContent).not.toContain('名次');
    expect(tiebreakWords('ratio-v1', true)).toEqual(['積分', '全組商率', '加賽']);
    expect([...stage(league.id).querySelectorAll('ol li')].map((el) => el.textContent)).toEqual(['積分', '商率', '加賽']);

    const formatWithoutForfeitScore = stage(grouped.id).innerHTML;
    for (const score of [0, 11]) {
      grouped.config.forfeitWinScore = score;
      await render();
      expect(stage(grouped.id).innerHTML).toBe(formatWithoutForfeitScore);
    }
    grouped.config.forfeitWinScore = 7;
    await render();
    const configured = stage(grouped.id).cloneNode(true) as HTMLElement;
    const forfeit = [...configured.querySelectorAll('[data-stage-fact]')]
      .find((row) => row.querySelector('dt')?.textContent === '棄權比分');
    expect(forfeit?.querySelector('dd')?.textContent).toBe('勝方 7 分、棄權方 0 分');
    forfeit?.remove();
    expect(configured.innerHTML).toBe(formatWithoutForfeitScore);

    grouped.config.forfeitLoseScore = 3;
    await render();
    expect(stage(grouped.id).textContent).toContain('勝方 7 分、棄權方 3 分');

    await act(async () => stage(single.id).querySelector('button')!.click());
    expect(host.querySelector('[role=dialog] [data-stage-detail]')?.textContent).toBe(
      '時間每場 7 局搶 13 分，局數到得分高者勝，同分加賽一局。',
    );
    await act(async () => host.querySelector<HTMLButtonElement>('[role=dialog] button')!.click());

    const more = stage(grouped.id).querySelector('button')!;
    more.focus();
    await act(async () => more.click());
    const dialog = host.querySelector('[role=dialog]')!;
    expect(dialog.querySelector('h3 span span')?.textContent).toContain('分組雙敗');
    expect(dialog.children[1].firstElementChild?.tagName).toBe('DL');
    expect(dialog.querySelector('[data-stage-detail]')).not.toBeNull();
    await act(async () => dialog.querySelector('button')!.click());
    expect(host.querySelector('[role=dialog]')).toBeNull();
    expect(document.activeElement).toBe(more);

    snapshot.rules = {
      tournamentId: snapshot.tournament.id,
      document: { version: 1, sections: [{ key: 'eligibility', hidden: false, body: '每隊至少 3 位選手。' }] },
      registration: EMPTY_REGISTRATION, awardRule: null, revision: 0, publishedAt: null,
      contentUpdatedAt: publicSnapshot.readAt,
    };
    await render(single.divisionId);
    expect(stages().map(({ dataset }) => dataset.infoStage)).toEqual([single.id]);
    const rulesSummary = [...host.querySelectorAll('button')].find((button) => button.textContent?.startsWith('競賽規程'))!;
    await act(async () => rulesSummary.click());
    const rules = host.querySelector('[data-info-rules]')!;
    const selected = snapshot.schedule.divisions.find(({ id }) => id === single.divisionId)!;
    expect(rules.textContent).toContain(`${selected.name}：上限 ${selected.details?.teamCap} 隊`);
    expect(rules.textContent).toContain('每隊至少 3 位選手。');
    expect(rules.textContent).not.toContain(snapshot.schedule.divisions.find(({ id }) => id === grouped.divisionId)!.name);

    await act(async () => host.querySelector('[role=dialog]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(host.querySelector('[data-info-rules]')).toBeNull();
    snapshot.rules.document.sections[0].hidden = true;
    await render();
    expect(stages()).toHaveLength(3);
    expect(host.querySelector('[data-info-rules]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    window.history.replaceState(null, '', '/');
  }
});
