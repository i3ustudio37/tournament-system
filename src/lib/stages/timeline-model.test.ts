import { describe, expect, it } from 'vitest';
import type { EventDay } from '@/lib/divisions/types';
import type { QuickSetupDraft } from '@/lib/tournaments/quick-setup';
import type { QuickEstimate } from '@/lib/tournaments/quick-setup-estimate';
import {
  quickSetupTimeline, scheduleStepTimeline, timelinePosition, timelineRoundVisibility, timelineTicks, visibleTimelineTicks,
} from './timeline-model';

const days: EventDay[] = ['2026-12-12', '2026-12-13'].map((date, index) => ({
  id: date, dayOrder: index + 1, date, startMinute: 480, endMinute: 1020,
  breaks: [
    { startMinute: 720, durationMinutes: 60, label: '午休' },
    { startMinute: 900, durationMinutes: 30, label: '下午休息' },
  ],
}));

const quickDivision: QuickSetupDraft['divisions'][number] = {
  name: '公開組', templateId: 'groups-double-elim-final', estimatedTeamCount: 16, dayNos: [1],
};

describe('quickSetupTimeline', () => {
  const estimateDivision = {
    name: '公開組', templateId: 'groups-double-elim-final' as const, matchCount: 20, courtMinutes: 600,
    unplaced: 0, end: { dayIndex: 0, minute: 900 },
    spans: [
      { kind: 'qualifying' as const, dayIndex: 0, startMinute: 480, endMinute: 710, roundStarts: [480] },
      { kind: 'final' as const, dayIndex: 0, startMinute: 780, endMinute: 900, roundStarts: [780] },
      { kind: 'final' as const, dayIndex: 1, startMinute: 780, endMinute: 980, roundStarts: [780] },
    ],
  };

  it('normalizes dates and bands, keeps assigned days, and stops breaks at the latest band', () => {
    const estimate: QuickEstimate = {
      status: 'fits', latest: estimateDivision.end, divisions: new Map([[0, estimateDivision]]),
      missingFormats: [], missingTeamCounts: [],
    };
    const model = quickSetupTimeline({ days, divisions: [quickDivision] }, estimate);
    expect(model.days).toEqual(['第 1 天 12/12（六）', '第 2 天 12/13（日）'].map(title => ({
      title, start: 480, end: 1020, breaks: [{ start: 720, end: 780 }, { start: 900, end: 930 }],
    })));
    expect(model.rows).toEqual([{
      id: '0', name: '公開組', status: 'fits', dayIndexes: [0],
      spans: [{ dayIndex: 0, start: 480, end: 710, kind: 'preliminary' }, { dayIndex: 0, start: 780, end: 900, kind: 'final' }],
      breaks: [{ dayIndex: 0, start: 720, end: 780 }],
    }]);
  });

  it('keeps overflow and both missing-estimate notes without drawing bands', () => {
    const estimate: QuickEstimate = {
      status: 'over', divisions: new Map([[0, { ...estimateDivision, unplaced: 4 }]]),
      missingFormats: [{ name: '全齡組', index: 1 }], missingTeamCounts: [{ name: 'U13', index: 2 }],
    };
    const model = quickSetupTimeline({ days, divisions: [
      quickDivision, { ...quickDivision, name: '全齡組', templateId: null },
      { ...quickDivision, name: 'U13', estimatedTeamCount: null },
    ] }, estimate);
    expect(model.rows).toEqual([
      { id: '0', name: '公開組', status: 'unplaced', note: '排不進 4 場', spans: [], breaks: [] },
      { id: '1', name: '全齡組', note: '賽制之後再設，沒有算進來', spans: [], breaks: [] },
      { id: '2', name: 'U13', note: '尚未填估計隊數，沒有算進來', spans: [], breaks: [] },
    ]);
  });
});

describe('scheduleStepTimeline', () => {
  it('retains overflow, both stage colors and round times for each day', () => {
    const model = scheduleStepTimeline(days, [{
      id: '23', name: '公開組', fit: 'unplaced',
      spans: [
        { stageId: 'p', dayIndex: 0, start: 480, end: 910, final: false },
        { stageId: 'f', dayIndex: 1, start: 550, end: 710, final: true },
      ],
      rounds: [{ stageId: 'f', dayIndex: 1, minute: 550, label: '冠亞軍', round: 1 }],
    }]);
    expect(model.rows).toEqual([{
      id: '23', name: '公開組', status: 'unplaced',
      spans: [{ dayIndex: 0, start: 480, end: 910, kind: 'preliminary' }, { dayIndex: 1, start: 550, end: 710, kind: 'final' }],
      rounds: [{ dayIndex: 1, minute: 550, label: '冠亞軍' }],
      breaks: [{ dayIndex: 0, start: 720, end: 780 }, { dayIndex: 0, start: 900, end: 910 }],
    }]);
  });

  it('draws no rest bands on inactive days or for a division without any placed range', () => {
    const model = scheduleStepTimeline(days, [
      { id: '1', name: '全齡組', fit: 'waiting', spans: [], rounds: [] },
      { id: '2', name: 'U13', fit: 'fits', spans: [{ stageId: 'p', dayIndex: 1, start: 480, end: 970, final: false }], rounds: [] },
    ]);
    expect(model.rows.map(({ breaks }) => breaks)).toEqual([
      [], [{ dayIndex: 1, start: 720, end: 780 }, { dayIndex: 1, start: 900, end: 930 }],
    ]);
  });
});

describe('timeline labels', () => {
  it('keeps the wizard scale with whole hours and the exact venue boundaries', () => {
    expect(timelineTicks({ start: 495, end: 1085 })).toEqual([
      { minute: 495, label: '08:15' }, { minute: 600, label: '10' }, { minute: 720, label: '12' },
      { minute: 840, label: '14' }, { minute: 960, label: '16' }, { minute: 1085, label: '18:05' },
    ]);
    expect(timelineTicks({ start: 540, end: 560 })).toEqual([{ minute: 540, label: '09' }, { minute: 560, label: '09:20' }]);
    expect(timelineTicks({ start: 1380, end: 1440 }).at(-1)).toEqual({ minute: 1440, label: '24' });
  });

  it('keeps both boundaries and only hides intermediate scale labels that collide', () => {
    const positions = [0, 0.15, 0.4, 0.85, 1];
    const widths = [30, 12, 12, 12, 30];
    expect(visibleTimelineTicks(positions, 170, widths)).toEqual([true, false, true, false, true]);
    expect(visibleTimelineTicks(positions, 250, widths)).toEqual([true, true, true, true, true]);
  });

  it('clamps positions to the day and omits round labels only when they overlap', () => {
    const day = { title: '第 1 天', start: 480, end: 1020, breaks: [] };
    const rounds = [480, 510, 660, 1020].map(minute => ({ dayIndex: 0, minute, label: String(minute) }));
    expect([420, 750, 1080].map(minute => timelinePosition(day, minute))).toEqual([0, 0.5, 1]);
    expect(timelineRoundVisibility(day, rounds, 320, 25)).toEqual([true, false, true, true]);
    expect(timelineRoundVisibility(day, rounds, 800, 25)).toEqual([true, true, true, true]);
  });
});
