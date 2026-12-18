import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { StageConfig, StageFormat } from '@/lib/engine';

import { validateStageConfig } from './config';
import {
  balancedGroupSizes,
  countTextsAreEqual,
  groupAdvanceCountsFitError,
  groupAdvanceCountsLimitError,
  groupAdvanceCountsState,
  parseCountTexts,
  resizeCountTexts,
  seedCountTexts,
  sumCountTexts,
} from './group-advance-counts';

interface CaseRow {
  name: string;
  format: StageFormat;
  config: StageConfig;
  entrantCount: number;
  isLastStage: boolean;
  expectedValid: boolean;
  nextPairingRule?: 'avoid-v1' | 'crossover-v1' | 'draw-v1' | null;
  nextByeRule?: 'draw' | 'fill-best-next' | null;
  expectedPairingValid?: boolean;
}

const CASES_PATH = join(__dirname, 'group-advance-counts.cases.json');
const cases = JSON.parse(readFileSync(CASES_PATH, 'utf8')) as CaseRow[];

describe('group advance counts: shared case table (TS must equal SQL)', () => {
  it('has the cases', () => {
    expect(cases.length).toBeGreaterThan(50);
  });

  it.each(cases.map((row) => [row.name, row] as const))('config: %s', (_name, row) => {
    const result = validateStageConfig('階段', row.config, {
      entrantCount: row.entrantCount,
      isLastStage: row.isLastStage,
    });
    expect(result.ok, result.ok ? '' : result.error).toBe(row.expectedValid);
  });

  const pairingCases = cases.filter((row) => row.expectedPairingValid !== undefined);

  it('has pairing cases', () => {
    expect(pairingCases.length).toBeGreaterThan(8);
  });

  it.each(pairingCases.map((row) => [row.name, row] as const))('pairing: %s', (_name, row) => {
    const advance = (row.config.advanceCount ?? 0) as number;
    const target: StageConfig = {
      format: 'single_elim',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
      placementScope: 2,
      advanceCount: null,
      ...(row.nextPairingRule ? { pairingRule: row.nextPairingRule } : {}),
      ...(row.nextByeRule ? { byeRule: row.nextByeRule } : {}),
    };
    const result = validateStageConfig('下一階段', target, {
      entrantCount: advance,
      isLastStage: true,
      sourceConfig: row.config,
      sourceEntrantCount: row.entrantCount,
    });
    expect(result.ok, result.ok ? '' : result.error).toBe(row.expectedPairingValid);
  });
});

describe('group advance counts: SQL test file embeds the JSON byte for byte', () => {
  it('has no drift between the SQL test and the JSON table', () => {
    const sql = readFileSync(
      join(__dirname, '..', '..', '..', 'supabase', 'tests', 'group_advance_counts_test.sql'),
      'utf8',
    );
    const begin = sql.indexOf('-- BEGIN group-advance-counts.cases.json');
    const end = sql.indexOf('-- END group-advance-counts.cases.json');
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(begin);
    const block = sql.slice(begin, end);
    const open = block.indexOf('$cases$');
    const close = block.lastIndexOf('$cases$');
    expect(open).toBeGreaterThanOrEqual(0);
    expect(close).toBeGreaterThan(open);
    const embedded = block.slice(open + '$cases$'.length, close);
    const json = readFileSync(CASES_PATH, 'utf8');
    expect(embedded.trim()).toBe(json.trim());
  });
});

describe('groupAdvanceCountsState', () => {
  const base = { groupCount: 3, advanceCount: 7 };
  it('classifies the key', () => {
    expect(groupAdvanceCountsState(undefined)).toBe('absent');
    expect(groupAdvanceCountsState(base)).toBe('absent');
    expect(groupAdvanceCountsState({ ...base, groupAdvanceCounts: [3, 2, 2] })).toBe('unequal');
    expect(groupAdvanceCountsState({ groupCount: 3, advanceCount: 6, groupAdvanceCounts: [2, 2, 2] })).toBe('equal');
    expect(groupAdvanceCountsState({ ...base, groupAdvanceCounts: [3, 2] })).toBe('malformed');
    expect(groupAdvanceCountsState({ ...base, groupAdvanceCounts: [3, 2, 1] })).toBe('malformed');
    expect(groupAdvanceCountsState({ ...base, groupAdvanceCounts: [2.5, 2.5, 2] })).toBe('malformed');
    expect(groupAdvanceCountsState({ ...base, groupAdvanceCounts: null as never })).toBe('malformed');
  });
});

describe('group limits', () => {
  it('balances groups with the larger ones first', () => {
    expect(balancedGroupSizes(7, 3)).toEqual([3, 2, 2]);
    expect(balancedGroupSizes(9, 3)).toEqual([3, 3, 3]);
  });

  it('is position independent', () => {
    expect(groupAdvanceCountsLimitError({ counts: [2, 2, 3], entrantCount: 7 })).toBeNull();
    expect(groupAdvanceCountsLimitError({ counts: [3, 3, 1], entrantCount: 7 })).not.toBeNull();
    expect(groupAdvanceCountsLimitError({ counts: [4, 1, 1], entrantCount: 8 })).not.toBeNull();
    expect(groupAdvanceCountsLimitError({ counts: [2, 1], entrantCount: 8, placementScope: 2 })).toBeNull();
    expect(groupAdvanceCountsLimitError({ counts: [3, 1], entrantCount: 8, placementScope: 2 })).not.toBeNull();
  });

  it('checks each count against its own drawn group', () => {
    const labelOf = (group: number) => String.fromCharCode(64 + group);
    expect(groupAdvanceCountsFitError({ counts: [3, 2, 2], groupSizes: [3, 2, 2], labelOf })).toBeNull();
    const message = groupAdvanceCountsFitError({ counts: [3, 3, 1], groupSizes: [3, 2, 2], labelOf });
    expect(message).toContain('B 組只有 2 隊');
    expect(
      groupAdvanceCountsFitError({ counts: [3, 1], groupSizes: [4, 4], placementScope: 2, labelOf }),
    ).toContain('A 組');
    expect(
      groupAdvanceCountsFitError({ counts: [4, 1], groupSizes: [4, 4], placementScope: 2, labelOf }),
    ).toBeNull();
  });
});

describe('form helpers', () => {
  it('seeds the boxes from an even split, remainder first', () => {
    expect(seedCountTexts(7, 3)).toEqual(['3', '2', '2']);
    expect(seedCountTexts(6, 3)).toEqual(['2', '2', '2']);
    expect(seedCountTexts(null, 3)).toEqual(['', '', '']);
    expect(seedCountTexts(7, 3, [1, 2, 4])).toEqual(['1', '2', '4']);
  });

  it('resizes with the group count', () => {
    expect(resizeCountTexts(['3', '2', '2'], 2, '1')).toEqual(['3', '2']);
    expect(resizeCountTexts(['3', '2'], 4, '1')).toEqual(['3', '2', '1', '1']);
  });

  it('sums, and says nothing while a box is empty or invalid', () => {
    expect(sumCountTexts(['3', '2', '2'])).toBe(7);
    expect(sumCountTexts(['3', '', '2'])).toBeNull();
    expect(sumCountTexts(['3', '2.5', '2'])).toBeNull();
    expect(parseCountTexts([' 3 ', 'x'])).toEqual([3, null]);
  });

  it('treats all-equal boxes as an even split', () => {
    expect(countTextsAreEqual(['2', '2', '2'])).toBe(true);
    expect(countTextsAreEqual(['3', '2', '2'])).toBe(false);
    expect(countTextsAreEqual(['2', '', '2'])).toBe(false);
  });
});
