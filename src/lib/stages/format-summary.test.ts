import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { FormatSummary } from '@/components/FormatSummary';
import { defaultStageConfig } from './config';
import { buildTournamentSummary } from './summary';
import type { StageRecord } from './types';

it('B4 FormatSummary adds the custom Swiss bye score beside the forfeit score', () => {
  const config = { ...defaultStageConfig('swiss'), forfeitWinScore: 11 };
  const record: StageRecord = {
    id: 'swiss', name: '瑞士制', format: 'swiss', divisionId: 'open', stageOrder: 1, status: 'draft', config,
  };
  const render = (overrides: Partial<StageRecord['config']>) => {
    const stage = { ...record, config: { ...config, ...overrides } };
    return renderToStaticMarkup(createElement(FormatSummary, {
      summary: buildTournamentSummary([stage]), stageRecords: [stage],
    }));
  };
  expect(render({ byeLoseScore: 5 })).toContain(
    '<dt>棄權比分</dt><dd>勝方 11 分、棄權方 0 分</dd><dt>輪空比分</dt><dd>得分 13、失分 5</dd>',
  );
  expect(render({})).not.toContain('<dt>輪空比分</dt>');
  expect(render({ byeLoseScore: 5, tiebreakRule: 'swiss-v2:ow.oow.pd;self=virtual;opp=full' }))
    .not.toContain('<dt>輪空比分</dt>');
});

it('displays a stage-specific Swiss bye score with the same tiebreak order as its division', () => {
  const swiss: StageRecord = {
    id: 'swiss-1', name: '瑞士第一階段', format: 'swiss', divisionId: 'open', stageOrder: 1, status: 'draft',
    config: {
      format: 'swiss', pointsToWin: 13, time: { mode: 'ends', endsLimit: 7, minutesPerEnd: 6, bufferMinutes: 8 },
      roundCount: 3, tiebreakRule: 'swiss-v2:ow.oow.pd;self=virtual;opp=full',
    },
  };
  const summary = buildTournamentSummary([
    swiss,
    { ...swiss, id: 'swiss-2', name: '瑞士第二階段', stageOrder: 2, config: { ...swiss.config, pointsToWin: 11 } },
  ]);
  const html = renderToStaticMarkup(createElement(FormatSummary, { summary }));

  expect(summary.stages[1].tiebreakers).toEqual(summary.tiebreakers);
  expect(html.match(/這個階段的比序/g)).toHaveLength(1);
  expect(html).toMatch(/瑞士第二階段.*這個階段的比序.*輪空算一勝，記 11:6。/);
  expect(html).toContain('輪空算一勝，記 13:7。');
});

it.each([undefined, 3])('shows the forfeit score once on the stage with a matching organizer record (%s)', (forfeitLoseScore) => {
  const qualifying: StageRecord = {
    id: 'qualifying', name: '預賽', format: 'round_robin', divisionId: 'open', stageOrder: 1, status: 'draft',
    config: { format: 'round_robin', pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 10 } },
  };
  const final = { ...qualifying, id: 'final', name: '決賽', stageOrder: 2 };
  const config = { ...qualifying.config, forfeitWinScore: 7 };
  const custom = { ...qualifying, config: { ...config, ...(forfeitLoseScore === undefined ? {} : { forfeitLoseScore }) } };
  const summary = buildTournamentSummary([custom, final]);
  const publicHtml = renderToStaticMarkup(createElement(FormatSummary, { summary }));
  const defaultHtml = renderToStaticMarkup(createElement(FormatSummary, { summary, stageRecords: [qualifying, final] }));
  const customHtml = renderToStaticMarkup(createElement(FormatSummary, { summary, stageRecords: [final, custom] }));
  const forfeitItem = `<dt>棄權比分</dt><dd>勝方 7 分、棄權方 ${forfeitLoseScore ?? 0} 分</dd>`;

  expect(publicHtml).not.toContain('棄權比分');
  expect(defaultHtml).toBe(publicHtml);
  expect(customHtml).toContain(forfeitItem);
  expect(customHtml.indexOf(forfeitItem)).toBeGreaterThan(customHtml.indexOf('預賽</h3>'));
  expect(customHtml.indexOf(forfeitItem)).toBeLessThan(customHtml.indexOf('決賽</h3>'));
  expect(customHtml.replace(forfeitItem, '')).toBe(defaultHtml);
});
