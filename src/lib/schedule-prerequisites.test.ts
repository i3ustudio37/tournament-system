import { describe, expect, it } from 'vitest';

import type { EventSchedule } from '@/lib/divisions/types';
import { collectDayWindowFields, validateDivisionResourceSelection } from '@/lib/divisions/validate';

import {
  applyAllResourceFields,
  schedulePrerequisites,
} from './schedule-prerequisites';

const READY_SCHEDULE: EventSchedule = {
  days: [
    {
      id: 'day-1',
      date: '2026-10-01',
      dayOrder: 1,
      startMinute: 540,
      endMinute: 1080,
      breaks: [],
    },
  ],
  courts: [{ id: 'court-1', courtNo: 1, name: '中央球場' }],
  divisions: [
    {
      id: 'division-a',
      divisionOrder: 1,
      name: '公開組',
      courtNos: [1],
      dayIndexes: [0],
      dayWindows: [{ eventDayId: 'day-1', startMinute: null, endMinute: null }],
    },
  ],
};

describe('schedulePrerequisites', () => {
  it('fails closed and exposes all top-level fixes for an empty schedule', () => {
    const model = schedulePrerequisites({ days: [], courts: [], divisions: [] }, null);

    expect(model.ready).toBe(false);
    expect(model.items).toEqual([
      {
        key: 'event-days',
        label: '比賽日',
        ready: false,
        detail: '尚未設定任何比賽日。',
        href: '#event-days',
      },
      {
        key: 'courts',
        label: '場地',
        ready: false,
        detail: '尚未設定任何場地。',
        href: '#courts',
      },
      {
        key: 'divisions',
        label: '組別',
        ready: false,
        detail: '尚未建立任何組別。',
        href: '#divisions',
      },
    ]);
  });

  it('reports a missing event day with a direct overview target', () => {
    const model = schedulePrerequisites(
      { ...READY_SCHEDULE, days: [] },
      '這場賽事還沒有設定任何比賽日。',
    );

    expect(model.items).toContainEqual({
      key: 'event-days',
      label: '比賽日',
      ready: false,
      detail: '尚未設定任何比賽日。',
      href: '#event-days',
    });
    expect(model.ready).toBe(false);
  });

  it('reports a missing court separately from event days', () => {
    const model = schedulePrerequisites(
      { ...READY_SCHEDULE, courts: [] },
      '這場賽事還沒有設定任何場地。',
    );

    expect(model.items).toContainEqual({
      key: 'courts',
      label: '場地',
      ready: false,
      detail: '尚未設定任何場地。',
      href: '#courts',
    });
  });

  it('reports that no division exists with a direct overview target', () => {
    const model = schedulePrerequisites(
      { ...READY_SCHEDULE, divisions: [] },
      '這場賽事還沒有建立任何組別。',
    );

    expect(model.items).toContainEqual({
      key: 'divisions',
      label: '組別',
      ready: false,
      detail: '尚未建立任何組別。',
      href: '#divisions',
    });
  });

  it('names a division that has no event-day allocation', () => {
    const division = { ...READY_SCHEDULE.divisions[0], dayIndexes: [], dayWindows: [] };
    const model = schedulePrerequisites(
      { ...READY_SCHEDULE, divisions: [division] },
      '「公開組」還沒有指定要在哪幾天比賽。',
    );

    expect(model.items).toContainEqual({
      key: 'division-a-days',
      label: '公開組 · 比賽日配給',
      ready: false,
      detail: '公開組尚未配給比賽日。',
      href: '#division-resources-division-a',
      applyAllDivisionId: 'division-a',
    });
  });

  it('reports day and court gaps by name across multiple divisions', () => {
    const model = schedulePrerequisites(
      {
        ...READY_SCHEDULE,
        divisions: [
          { ...READY_SCHEDULE.divisions[0], courtNos: [] },
          {
            ...READY_SCHEDULE.divisions[0],
            id: 'division-b',
            divisionOrder: 2,
            name: '女子組',
            dayIndexes: [],
            dayWindows: [],
          },
        ],
      },
      '「公開組」還沒有指定要用哪幾面場地。',
    );

    expect(model.items.filter((item) => !item.ready).map((item) => item.label)).toEqual([
      '公開組 · 場地配給',
      '女子組 · 比賽日配給',
    ]);
  });

  it('allows multiple divisions to share the same event day and court', () => {
    const model = schedulePrerequisites(
      {
        ...READY_SCHEDULE,
        divisions: [
          READY_SCHEDULE.divisions[0],
          {
            ...READY_SCHEDULE.divisions[0],
            id: 'division-b',
            divisionOrder: 2,
            name: '女子組',
          },
        ],
      },
      null,
    );

    expect(model.ready).toBe(true);
    expect(model.items.filter((item) => !item.ready)).toEqual([]);
  });

  it('fails closed when the resource snapshot is incomplete', () => {
    expect(schedulePrerequisites({ ...READY_SCHEDULE, days: [] }, null).ready).toBe(false);
  });

  it('fails closed for stale day indexes and court numbers', () => {
    const model = schedulePrerequisites(
      {
        ...READY_SCHEDULE,
        divisions: [{ ...READY_SCHEDULE.divisions[0], dayIndexes: [9], courtNos: [99] }],
      },
      null,
    );

    expect(model.ready).toBe(false);
    expect(model.items.filter((item) => !item.ready).map((item) => item.key)).toEqual([
      'division-a-days',
      'division-a-courts',
    ]);
  });

  it('accepts a valid allocation even when stale references remain beside it', () => {
    const model = schedulePrerequisites(
      {
        ...READY_SCHEDULE,
        divisions: [
          {
            ...READY_SCHEDULE.divisions[0],
            dayIndexes: [0, 9],
            courtNos: [1, 99],
          },
        ],
      },
      null,
    );

    // The generator deliberately filters stale references and schedules with the
    // remaining valid subset, so the checklist must use the same readiness rule.
    expect(model.ready).toBe(true);
    expect(model.items).toContainEqual({
      key: 'division-a-resources',
      label: '公開組 · 資源配給',
      ready: true,
      detail: '已配給比賽日與場地。',
      href: '#division-resources-division-a',
    });
  });

  it('uses division ids for keys and anchors when names are identical', () => {
    const model = schedulePrerequisites(
      {
        ...READY_SCHEDULE,
        divisions: [
          READY_SCHEDULE.divisions[0],
          { ...READY_SCHEDULE.divisions[0], id: 'division-b', divisionOrder: 2 },
        ],
      },
      null,
    );

    expect(model.items.filter((item) => item.key.endsWith('-resources'))).toMatchObject([
      { key: 'division-a-resources', href: '#division-resources-division-a' },
      { key: 'division-b-resources', href: '#division-resources-division-b' },
    ]);
  });

  it('is ready only when resources and the complete generator are ready', () => {
    const ready = schedulePrerequisites(READY_SCHEDULE, null);
    const generatorBlocked = schedulePrerequisites(
      READY_SCHEDULE,
      '「公開組」至少需要兩支隊伍才能產生賽程。',
    );

    expect(ready.ready).toBe(true);
    expect(ready.items.every((item) => item.ready)).toBe(true);
    expect(ready.items).toContainEqual({
      key: 'division-a-resources',
      label: '公開組 · 資源配給',
      ready: true,
      detail: '已配給比賽日與場地。',
      href: '#division-resources-division-a',
    });
    expect(generatorBlocked.ready).toBe(false);
    expect(generatorBlocked.items.at(-1)).toEqual({
      key: 'generator',
      label: '其他產生條件',
      ready: false,
      detail: '「公開組」至少需要兩支隊伍才能產生賽程。',
      href: '#division-readiness',
    });
  });
});

describe('applyAllResourceFields', () => {
  it('matches the existing replaceDivisionResources form contract in one payload', () => {
    const schedule: EventSchedule = {
      ...READY_SCHEDULE,
      days: [
        READY_SCHEDULE.days[0],
        { ...READY_SCHEDULE.days[0], id: 'day-2', date: '2026-10-02', dayOrder: 2 },
      ],
      courts: [
        READY_SCHEDULE.courts[0],
        { id: 'court-2', courtNo: 2, name: null },
      ],
    };

    expect(applyAllResourceFields('tournament-1', 'division-a', 17, schedule)).toEqual([
      ['tournamentId', 'tournament-1'],
      ['divisionId', 'division-a'],
      ['revision', '17'],
      ['courtIds', 'court-1'],
      ['courtIds', 'court-2'],
      ['dayIds', 'day-1'],
      ['dayIds', 'day-2'],
    ]);
  });

  it('preserves existing day-window overrides while leaving newly allocated days inherited', () => {
    const schedule: EventSchedule = {
      ...READY_SCHEDULE,
      days: [
        { ...READY_SCHEDULE.days[0], endMinute: 1440 },
        { ...READY_SCHEDULE.days[0], id: 'day-2', date: '2026-10-02', dayOrder: 2 },
      ],
      divisions: [
        {
          ...READY_SCHEDULE.divisions[0],
          dayWindows: [
            { eventDayId: 'day-1', startMinute: 600, endMinute: 1440 },
            { eventDayId: 'day-2', startMinute: 660, endMinute: 1020 },
          ],
        },
      ],
    };
    const fields = applyAllResourceFields('tournament-1', 'division-a', 17, schedule);
    const formData = new FormData();
    for (const [name, value] of fields) formData.append(name, value);

    expect(fields).toContainEqual(['dayWindow:day-1:0:start', '10:00']);
    expect(fields).toContainEqual(['dayWindow:day-1:0:end', '24:00']);
    expect(fields.some(([name]) => name.startsWith('dayWindow:day-2:'))).toBe(false);
    expect(
      validateDivisionResourceSelection(
        {
          revision: formData.get('revision'),
          courtIds: formData.getAll('courtIds'),
          dayIds: formData.getAll('dayIds'),
          dayOverrides: collectDayWindowFields(schedule.days.map((day) => day.id), formData),
        },
        schedule,
        'division-a',
      ),
    ).toEqual({
      ok: true,
      value: {
        revision: 17,
        courtIds: ['court-1'],
        dayWindows: [
          { eventDayId: 'day-1', startMinute: 600, endMinute: 1440 },
          { eventDayId: 'day-2', startMinute: null, endMinute: null },
        ],
      },
    });
  });

  it('keeps every window of a day, in order, and nothing for a whole day', () => {
    const schedule: EventSchedule = {
      ...READY_SCHEDULE,
      days: [
        { ...READY_SCHEDULE.days[0], endMinute: 1080 },
        { ...READY_SCHEDULE.days[0], id: 'day-2', date: '2026-10-02', dayOrder: 2 },
      ],
      divisions: [
        {
          ...READY_SCHEDULE.divisions[0],
          dayIndexes: [0, 1],
          dayWindows: [
            { eventDayId: 'day-1', startMinute: 480, endMinute: 600 },
            { eventDayId: 'day-1', startMinute: 780, endMinute: 900 },
            { eventDayId: 'day-2', startMinute: null, endMinute: null },
          ],
        },
      ],
    };
    const fields = applyAllResourceFields('tournament-1', 'division-a', 17, schedule);
    expect(fields.filter(([name]) => name.startsWith('dayWindow:'))).toEqual([
      ['dayWindow:day-1:0:start', '08:00'],
      ['dayWindow:day-1:0:end', '10:00'],
      ['dayWindow:day-1:1:start', '13:00'],
      ['dayWindow:day-1:1:end', '15:00'],
    ]);
  });
});
