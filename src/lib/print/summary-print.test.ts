import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { summaryFixture } from '@/app/style-check/print/summary/fixture';
import { SummaryPrint } from '@/app/(app)/t/[id]/summary/SummaryPrint';
import { SummaryView } from '@/app/(app)/t/[id]/summary/SummaryView';
import { StageSummaryTab } from '@/app/(app)/t/[id]/stages/StageSummaryTab';
import SummaryPrintSpecimen from '@/app/style-check/print/summary/page';
import { stageSummaryFixture } from '@/app/style-check/print/stage-summary/fixture';
import StageSummaryPrintSpecimen from '@/app/style-check/print/stage-summary/page';
import type { StageRecord } from '@/lib/stages/types';

describe('summary print sheets', () => {
  it.each([undefined, 3])('adds only the configured forfeit score row to each summary and its printout (%s)', (forfeitLoseScore) => {
    const renderSummaries = (forfeitWinScore?: number, lose?: number) => [
      renderToStaticMarkup(createElement(SummaryView, {
        renderSnapshot: {
          ...summaryFixture,
          stages: summaryFixture.stages.map((stage, index) => index === 0
            ? { ...stage, config: { ...stage.config, forfeitWinScore, ...(lose === undefined ? {} : { forfeitLoseScore: lose }) } }
            : stage),
        },
      })),
      renderToStaticMarkup(createElement(StageSummaryTab, {
        ...stageSummaryFixture,
        stages: stageSummaryFixture.stages.map((stage, index) => index === 0
          ? { ...stage, config: { ...stage.config, forfeitWinScore, ...(lose === undefined ? {} : { forfeitLoseScore: lose }) } }
          : stage),
      })),
    ];

    const defaults = renderSummaries();
    expect(renderSummaries(0)).toEqual(defaults);
    expect(renderSummaries(13)).toEqual(defaults);

    const score = `勝方 7 分、棄權方 ${forfeitLoseScore ?? 0} 分`;
    const screenItem = `<dt>棄權比分</dt><dd>${score}</dd>`;
    const printRow = `<tr><th scope="row">棄權比分</th><td>${score}</td></tr>`;
    renderSummaries(7, forfeitLoseScore).forEach((html, index) => {
      const [screen, print] = html.split('data-summary-document=""');
      expect(screen).toContain(screenItem);
      expect(print).toContain(printRow);
      expect(html.replace(screenItem, '').replace(printRow, '')).toBe(defaults[index]);
    });
  });

  it.each([
    ['賽制摘要', SummaryPrintSpecimen],
    ['階段摘要', StageSummaryPrintSpecimen],
  ])('prints the three stage keys and names the destination in %s', (_name, Specimen) => {
    const html = renderToStaticMarkup(createElement(Specimen));
    expect(html).toContain('<th scope="row">名次範圍</th><td>「決賽」決定第 1–4 名</td>');
    expect(html).toContain('<th scope="row">同輪名次</th><td>同一輪淘汰的隊伍加賽分出名次</td>');
    expect(html).toContain('<th scope="row">晉級配對</th><td>「預賽」晉級的 16 隊隨機抽籤配對</td>');
    expect(html).toContain('<th scope="row">晉級</th><td>前 16 名晉級 決賽</td>');
    const print = html.split('data-summary-document=""')[1];
    expect(print).toContain('<th scope="row">晉級</th><td>成績即為最終名次</td>');
    expect(print).not.toContain('是最後一個階段');
    expect(print).not.toContain('<th scope="row">場地</th>');
    expect(print).not.toContain('開賽時間是預估值');
    expect(html).not.toContain('data-print-time');
    expect(html).not.toContain('接上頁');
    expect(html).not.toContain('data-print-page-number');
  });

  it('prints the selected division and its ranking criteria on one page', () => {
    const html = renderToStaticMarkup(createElement(StageSummaryPrintSpecimen));
    expect(html.match(/data-print-page=""/g)).toHaveLength(1);
    expect(html).toContain('賽制摘要 · 公開組');
    expect(html).toContain('17 隊 · 2 個階段');
    expect(html).toContain('排名與同分處理 · 「預賽」');
    expect(html).toContain('第 6 順位');
    expect(html).not.toContain('長青組');
  });

  it('prints four divisions across two pages in division order', () => {
    const html = renderToStaticMarkup(createElement(SummaryPrintSpecimen)).split('data-summary-document=""')[1];
    const [, firstPage, ...continuations] = html.split('data-print-page=""');
    expect(continuations).toHaveLength(1);
    expect(firstPage).toMatch(/組別 1 · 公開組.*aria-label="預賽".*aria-label="決賽"/);
    expect(firstPage).toContain(' · 賽事總覽、組別 1</span>');
    expect(firstPage).not.toContain('組別 2 · U13');
    expect(continuations[0]).toContain(' · 組別 2–4</span>');
    expect(html.match(/data-print-continuation="true"/g)).toHaveLength(1);
    expect(html).toMatch(/組別 1 · 公開組.*組別 2 · U13.*組別 3 · 長青組.*組別 4 · 女子組/);
  });

  it('prints the web descriptions for grouped and regular double elimination in both summaries', () => {
    const [first, second] = summaryFixture.stages.filter(({ divisionId }) => divisionId === 'division-1');
    const records: StageRecord[] = [
      { ...first, format: 'group_double_elim', config: { ...first.config, format: 'group_double_elim', groupCount: 2 } },
      { ...second, format: 'double_elim', config: { ...second.config, format: 'double_elim' } },
    ];

    const tournament = renderToStaticMarkup(createElement(SummaryView, {
      renderSnapshot: { ...summaryFixture, stages: records },
    }));
    const division = renderToStaticMarkup(createElement(StageSummaryTab, {
      ...stageSummaryFixture,
      stages: records.map(({ id, name, config }) => ({ clientKey: id, existingStageId: id, name, config })),
    }));

    for (const html of [tournament, division]) {
      const print = html.split('data-summary-document=""')[1];
      expect(print).toContain('各組各打雙敗淘汰，輸兩場才淘汰；勝部冠軍為分組第 1 名，敗部冠軍為分組第 2 名，不打冠軍賽。');
      expect(print).toContain('輸兩場才淘汰；勝部冠軍和敗部冠軍打冠軍賽。');
    }
  });

  it('keeps the ranking behavior of tied same-round finishes', () => {
    const records = summaryFixture.stages.filter(({ divisionId }) => divisionId === 'division-1')
      .map((stage) => stage.format === 'single_elim' ? { ...stage, config: { ...stage.config, tieMode: 'tie' as const } } : stage);
    const html = renderToStaticMarkup(createElement(SummaryPrint, {
      eventName: '星芽盃', divisions: [{ id: 'division-1', title: '公開組', teamCount: 17, records }],
    }));
    expect(html).toContain('<th scope="row">同輪名次</th><td>同輪淘汰並列</td>');
  });
});
