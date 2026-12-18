import { describe, expect, it } from 'vitest';
import { wideRoundRobinCardLayout } from './RoundRobinChart';
import { scaledRoundRobinFont } from './RoundRobinDiagram';

const measured = { nameWidth: 102, cellWidth: 44, teams: 5 };
describe('wide round-robin: complete table first, largest square within its height', () => {
  it.each([
    [1112, 589, false, 589], // 1194×834, one division, card starts at98.
    [752, 949, true, 673], // 834×1194: stacked673 is larger than side-by-side406.
    [1166, 555, false, 555],
    [634, 655, true, 379],
  ])('at inner %s×%s chooses stacked=%s and square=%s', (width, height, stacked, size) => {
    const result = wideRoundRobinCardLayout({ width, height, ...measured });
    expect(result.stacked).toBe(stacked);
    expect(result.diagramSize).toBe(size);
    expect(result.contentHeight).toBeLessThanOrEqual(height);
    expect(result.tableWidth).toBeGreaterThanOrEqual(result.tableMinWidth);
    expect(result.table.nameWidth).toBe(102);
    expect(result.table.cellWidth).toBeGreaterThanOrEqual(44);
    expect(result.table.scroll).toBe(false);
    expect(result.table.nameWidth + result.table.cellWidth * 5).toBe(result.tableWidth);
    if (stacked) expect(result.tableWidth).toBe(width);
  });

  it('chooses side-by-side on a tie and switches only when stacking produces a larger square', () => {
    const input = { ...measured, width: 706, height: 636 };
    expect(wideRoundRobinCardLayout(input).stacked).toBe(false);
    expect(wideRoundRobinCardLayout(input).diagramSize).toBe(360);
    expect(wideRoundRobinCardLayout({ ...input, height: 637 }).stacked).toBe(true);
    expect(wideRoundRobinCardLayout({ ...input, height: 637 }).diagramSize).toBe(361);
    const belowOldThreshold = wideRoundRobinCardLayout({ ...input, width: 690, height: 400 });
    expect(belowOldThreshold.stacked).toBe(false);
    expect(belowOldThreshold.diagramSize).toBe(344);
  });

  it('reserves measured longer names and wider scores before comparing both layouts', () => {
    const input = { ...measured, width: 706, height: 800 };
    const longNames = wideRoundRobinCardLayout({ ...input, width: 752, nameWidth: 160 });
    expect(longNames.tableMinWidth).toBe(380);
    expect(longNames.stacked).toBe(true);
    const wideScores = wideRoundRobinCardLayout({ ...input, width: 752, cellWidth: 60 });
    expect(wideScores.tableMinWidth).toBe(402);
    expect(wideScores.stacked).toBe(true);
    expect(wideScores.diagramSize).toBe(524);
  });

  it('caps a side-by-side square by height and derives the stacked square from team count', () => {
    const capped = wideRoundRobinCardLayout({ ...measured, width: 1112, height: 400 });
    expect(capped.diagramSize).toBe(400);
    expect(capped.table.tableHeight).toBe(252);
    const four = wideRoundRobinCardLayout({ ...measured, teams: 4, width: 634, height: 655 });
    expect(four.table.tableHeight).toBe(208);
    expect(four.diagramSize).toBe(423);
  });

  it('compares the raw candidates before applying the300 minimum in either layout', () => {
    const minimum = wideRoundRobinCardLayout({ ...measured, width: 380, height: 570 });
    expect(minimum.stacked).toBe(true); // Stacked294 beats side-by-side34 before clamping.
    expect(minimum.diagramSize).toBe(300);
    expect(minimum.contentHeight).toBeGreaterThan(570); // Explicit300 minimum wins in the extreme case.
    const short = wideRoundRobinCardLayout({ ...measured, width: 1112, height: 250 });
    expect(short.stacked).toBe(false);
    expect(short.diagramSize).toBe(300);
    expect(short.contentHeight).toBeGreaterThan(250);
  });
});

describe('wide diagram proportional text with a table-font ceiling', () => {
  it('scales names, scores and node numerals from the300 baseline and caps each screen font', () => {
    expect(scaledRoundRobinFont(10, 300, 16.8)).toBe(10);
    expect(scaledRoundRobinFont(10, 450, 16.8)).toBe(15);
    expect(scaledRoundRobinFont(10, 600, 16.8)).toBe(16.8);
    expect(scaledRoundRobinFont(12 * 300 / 420, 406, 14.4)).toBeLessThan(14.4);
    expect(scaledRoundRobinFont(12 * 300 / 420, 600, 14.4)).toBe(14.4);
    expect(scaledRoundRobinFont(12 * 300 / 420, 600, 11 * 1.2)).toBe(13.2);
  });
});
