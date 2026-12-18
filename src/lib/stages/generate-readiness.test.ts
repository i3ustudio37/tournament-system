import { describe, expect, it } from 'vitest';

import type { Division } from '@/lib/divisions/types';
import type { CourtSharing } from '@/lib/engine';

import {
  buildGenerateReadiness,
  closingMargin,
  describeAvailableTime,
  describeStuck,
  describeUnplacedRounds,
  formatDuration,
  formatTimePoint,
  planTrial,
  type ReadinessInput,
} from './generate-readiness';
import { adviseScheduleFit } from './schedule-advice';
import { threeDivisionEvent, stageOf, teamsOf } from './trial-fixtures';

function inputOf(event: ReturnType<typeof threeDivisionEvent>, mutate?: {
  teams?: Record<string, number>;
  dropStages?: string[];
  divisions?: (division: Division) => Division;
}): ReadinessInput {
  const teams = event.divisions.flatMap((entry) => teamsOf(mutate?.teams?.[entry.division.id] ?? entry.roster.length,
    entry.division.divisionOrder).map((team) => ({ ...team, divisionId: entry.division.id })));
  return {
    schedule: mutate?.divisions
      ? { ...event.schedule, divisions: event.schedule.divisions.map(mutate.divisions) }
      : event.schedule,
    teams,
    stages: event.stages.filter((stage) => !(mutate?.dropStages ?? []).includes(stage.divisionId)),
  };
}

describe('buildGenerateReadiness', () => {
  it('marks every division ready and gives each its times when everything fits', () => {
    const readiness = buildGenerateReadiness(inputOf(threeDivisionEvent()));
    expect(readiness.total).toBe(3);
    expect(readiness.readyCount).toBe(3);
    expect(readiness.temporaryDraw).toBe(true);
    expect(readiness.fullResult.ok).toBe(true);

    for (const division of readiness.divisions) {
      expect(division.checks.map((check) => check.key)).toEqual(['teams', 'stages', 'days', 'courts', 'time']);
      expect(division.checks.every((check) => check.state === 'ok')).toBe(true);
      expect(division.fit.state).toBe('fits');
    }
    const a = readiness.divisions[0];
    expect(a.stageSummary).toBe('預賽（分組循環，3 組） → 決賽（單敗淘汰）');
    expect(a.checks[0].value).toBe('18 隊');
    expect(a.checks[2].value).toBe('8/15（六）08:00–24:00');
    expect(a.checks[2].extra).toContain('午休 12:00–12:40');
    expect(a.checks[3].value).toBe('8 面');
    expect(a.checks[4].value).toMatch(/^\d+ 場，預計 \d{2}:\d{2} 結束$/);
  });

  it('keeps the ready divisions\' times when another division is not ready, and says why', () => {
    const readiness = buildGenerateReadiness(inputOf(threeDivisionEvent(), { teams: { C: 0 }, dropStages: ['C'] }));
    expect(readiness.readyCount).toBe(2);
    expect(readiness.fullResult.ok).toBe(false);

    const [a, b, c] = readiness.divisions;
    expect(a.fit.state).toBe('fits');
    expect(b.fit.state).toBe('fits');
    expect(c.ready).toBe(false);
    expect(c.fit).toEqual({ state: 'waiting' });
    const [teams, stages, days, courts, time] = c.checks;
    expect(teams).toMatchObject({ state: 'warn', value: '0 隊，至少需要 2 隊', linkLabel: '前往隊伍名單 →' });
    expect(stages).toMatchObject({ state: 'warn', value: '還沒有任何階段' });
    expect(days.state).toBe('ok');
    expect(courts.state).toBe('ok');
    expect(time.state).toBe('wait');
    expect(time.value).toContain('才能試排');
  });

  it('flags a division with no days or courts, and leaves the rest', () => {
    const readiness = buildGenerateReadiness(inputOf(threeDivisionEvent(), {
      divisions: (division) => division.id === 'B' ? { ...division, courtNos: [], dayIndexes: [] } : division,
    }));
    const b = readiness.divisions[1];
    expect(b.ready).toBe(false);
    expect(b.checks[2]).toMatchObject({ state: 'warn', value: '尚未分配比賽日' });
    expect(b.checks[3]).toMatchObject({ state: 'warn', value: '尚未分配場地' });
    expect(readiness.divisions[0].fit.state).toBe('fits');
  });

  it('turns the time check yellow and lists what did not fit when a division cannot fit', () => {
    const readiness = buildGenerateReadiness(inputOf(threeDivisionEvent({ dayEndMinute: 16 * 60 })));
    const unplaced = readiness.divisions.filter((division) => division.fit.state === 'unplaced');
    expect(unplaced.length).toBeGreaterThan(0);
    expect(readiness.fullResult.ok).toBe(false);

    for (const division of unplaced) {
      const time = division.checks[4];
      expect(time).toMatchObject({ state: 'warn', target: 'analyze', linkLabel: '分析原因與調整方式 ↓' });
      expect(time.value).toMatch(/^\d+ 場排不進比賽時間裡$/);
      expect(time.extra).toBe('關門 16:00');
      if (division.fit.state !== 'unplaced') continue;
      expect(division.fit.rounds.length).toBeGreaterThan(0);
      expect(division.fit.availability.availableMinutes).toBe(8 * 60 - 40);
    }
  });

  it('sets aside a division whose own stage settings are rejected, and trials the rest', () => {
    const event = threeDivisionEvent();
    const broken = {
      ...inputOf(event),
      stages: event.stages.map((stage) => stage.id === 'B1'
        ? stageOf('B1', 1, '預賽', 'round_robin', { ...stage.config, advanceCount: 99 }, 'B')
        : stage),
    };
    const readiness = buildGenerateReadiness(broken);
    const b = readiness.divisions[1];
    expect(b.ready).toBe(false);
    expect(b.checks[1]).toMatchObject({ state: 'warn', target: 'stages' });
    expect(b.checks[1].value).toContain('樂活組');
    expect(readiness.divisions[0].fit.state).toBe('fits');
    expect(planTrial(broken).configErrors.has('B')).toBe(true);
  });
});

describe('共用場地排法（#44）', () => {
  const withSharing = (courtSharing?: CourtSharing): ReadinessInput => {
    const input = inputOf(threeDivisionEvent());

    return { ...input, schedule: { ...input.schedule, courtSharing } };
  };

  it('一組先打完與省略設定逐位元相同；輪流會傳到試排與整場結果', () => {
    const plain = buildGenerateReadiness(withSharing());
    const sequential = buildGenerateReadiness(withSharing({ mode: 'sequential', fillIdleCourts: true }));
    const alternate = buildGenerateReadiness(withSharing({ mode: 'alternate', fillIdleCourts: true }));

    expect(sequential).toEqual(plain);
    expect(alternate.fullResult).not.toEqual(plain.fullResult);
    expect(alternate.divisions.map((division) => division.checks[4].value)).not.toEqual(
      plain.divisions.map((division) => division.checks[4].value),
    );
  });

  it('並列兩種排法在全部重新產生時的試排結果', () => {
    const alternate = buildGenerateReadiness(withSharing({ mode: 'alternate', fillIdleCourts: true })).courtSharing;
    const sequential = buildGenerateReadiness(withSharing({ mode: 'sequential', fillIdleCourts: true })).courtSharing;

    expect(alternate.policy).toEqual({ mode: 'alternate', fillIdleCourts: true });
    expect(alternate.sharesCourts).toBe(true);
    expect(alternate.comparison?.other.policy).toEqual({ mode: 'sequential', fillIdleCourts: true });
    // 兩邊互為「另一種排法」：數字必須對得上，證明另一種排法真的換了設定重跑。
    expect(alternate.comparison?.current).toEqual(sequential.comparison?.other.totals);
    expect(alternate.comparison?.other.totals).toEqual(sequential.comparison?.current);
    expect(alternate.comparison?.current).not.toEqual(alternate.comparison?.other.totals);
  });

  it('一組先打完時「另一種排法」一律是輪流＋空場往前補（#44 待決 7）', () => {
    const stored = buildGenerateReadiness(withSharing({ mode: 'sequential', fillIdleCourts: false })).courtSharing;
    const filled = buildGenerateReadiness(withSharing({ mode: 'alternate', fillIdleCourts: true })).courtSharing;

    expect(stored.comparison?.other.policy).toEqual({ mode: 'alternate', fillIdleCourts: true });
    expect(stored.comparison?.other.totals).toEqual(filled.comparison?.current);
  });

  it('沒有整場退回時不說明（#44 待決 1）', () => {
    for (const courtSharing of [
      { mode: 'sequential', fillIdleCourts: true },
      { mode: 'alternate', fillIdleCourts: true },
    ] as const) {
      expect(buildGenerateReadiness(withSharing(courtSharing)).courtSharing.fillFallback).toBeNull();
    }
  });

  it('沒有設定時視為一組先打完；沒有共用場地時不比較', () => {
    expect(buildGenerateReadiness(withSharing()).courtSharing.policy).toEqual({ mode: 'sequential', fillIdleCourts: true });

    const input = inputOf(threeDivisionEvent(), {
      divisions: (division) => ({ ...division, courtNos: { A: [1, 2, 3], B: [4, 5], C: [6, 7, 8] }[division.id]! }),
    });
    const summary = buildGenerateReadiness(input).courtSharing;

    expect(summary.sharesCourts).toBe(false);
    expect(summary.comparison).toBeNull();
  });

  it('有組別未就緒時試排沒有結果，不比較', () => {
    const input = inputOf(threeDivisionEvent(), { teams: { C: 0 }, dropStages: ['C'] });

    expect(buildGenerateReadiness(input).courtSharing.comparison).toBeNull();
  });

  it('分析原因與調整方式也用同一個設定', () => {
    const run = (courtSharing?: CourtSharing) => {
      const input = withSharing(courtSharing);
      const plan = planTrial(input);

      return adviseScheduleFit({
        resources: input.schedule,
        divisions: plan.candidates,
        drawSnapshots: {},
        retainedMatches: plan.retained,
        divisionId: 'C',
      });
    };

    expect(run({ mode: 'sequential', fillIdleCourts: true })).toEqual(run());
    expect(run({ mode: 'alternate', fillIdleCourts: true })).not.toEqual(run());
  });
});

describe('analysis from a readiness plan', () => {
  it('runs on the same divisions the page trialled', () => {
    const input = inputOf(threeDivisionEvent({ dayEndMinute: 16 * 60 }));
    const plan = planTrial(input);
    const analysis = adviseScheduleFit({
      resources: { days: input.schedule.days, courts: input.schedule.courts },
      divisions: plan.candidates,
      divisionId: 'A',
    });
    expect(analysis.unplaced).toBeGreaterThan(0);
    expect(analysis.trialsUsed).toBeLessThanOrEqual(60);
    expect(describeStuck(analysis, input.schedule.days.map((day) => day.date)).length).toBeGreaterThan(0);
  });
});

describe('copy helpers', () => {
  it('formats durations in hours and minutes', () => {
    expect(formatDuration(40)).toBe('40 分鐘');
    expect(formatDuration(80)).toBe('1 小時 20 分');
    expect(formatDuration(120)).toBe('2 小時');
  });

  it('shows the date only for multi-day events', () => {
    expect(formatTimePoint({ dayIndex: 0, minute: 16 * 60 + 40 }, ['2026-10-10'])).toBe('16:40');
    expect(formatTimePoint({ dayIndex: 1, minute: 11 * 60 + 50 }, ['2026-10-10', '2026-10-11'])).toBe('10/11 11:50');
  });

  it('compares the finish with closing time', () => {
    const end = { dayIndex: 0, minute: 16 * 60 + 40 };
    expect(closingMargin(end, 18 * 60)).toBe('比關門 18:00 早 1 小時 20 分');
    expect(closingMargin(end, end.minute)).toBe('剛好在關門 16:40 時結束');
    expect(closingMargin({ dayIndex: 0, minute: 19 * 60 + 50 }, 18 * 60)).toBe('比關門 18:00 晚 1 小時 50 分');
    expect(closingMargin(end, null)).toBeNull();
  });

  it('describes the unplaced rounds per stage', () => {
    const round = (stageId: string, stageName: string, round: number, unplaced: number) =>
      ({ stageId, stageName, stageOrder: 1, round, unplaced, roundSize: unplaced });
    expect(describeUnplacedRounds([round('s', '決賽', 2, 4), round('s', '決賽', 3, 2), round('s', '決賽', 4, 1)]))
      .toEqual(['決賽第 2～4 輪，共 7 場']);
    expect(describeUnplacedRounds([round('s', '決賽', 3, 1)])).toEqual(['決賽第 3 輪，共 1 場']);
    expect(describeUnplacedRounds([round('s', '決賽', 1, 1), round('s', '決賽', 3, 1)])).toEqual(['決賽第 1、3 輪，共 2 場']);
  });

  it('describes the available time with breaks', () => {
    expect(describeAvailableTime('公開組', {
      days: [{
        dayIndex: 0, date: '2026-10-10', windows: [{ startMinute: 480, endMinute: 1080 }],
        startMinute: 480, endMinute: 1080, breakMinutes: 40,
      }],
      availableMinutes: 560,
    })).toBe('公開組只分配到 10/10（六）08:00–18:00，扣掉休息 40 分鐘，共 9 小時 20 分。');
  });

  it('lists every window of a multi-window day', () => {
    expect(describeAvailableTime('女子組', {
      days: [{
        dayIndex: 0, date: '2026-10-10',
        windows: [{ startMinute: 480, endMinute: 600 }, { startMinute: 780, endMinute: 900 }],
        startMinute: 480, endMinute: 900, breakMinutes: 0,
      }],
      availableMinutes: 240,
    })).toBe('女子組只分配到 10/10（六）08:00–10:00、13:00–15:00，共 4 小時。');
  });

  it('separates days with ； once any day has several windows', () => {
    expect(describeAvailableTime('女子組', {
      days: [{
        dayIndex: 0, date: '2026-10-10',
        windows: [{ startMinute: 480, endMinute: 600 }, { startMinute: 780, endMinute: 900 }],
        startMinute: 480, endMinute: 900, breakMinutes: 0,
      }, {
        dayIndex: 1, date: '2026-10-11',
        windows: [{ startMinute: 480, endMinute: 1020 }],
        startMinute: 480, endMinute: 1020, breakMinutes: 0,
      }],
      availableMinutes: 780,
    })).toBe('女子組只分配到 10/10（六）08:00–10:00、13:00–15:00；10/11（日）08:00–17:00，共 13 小時。');
  });
});
