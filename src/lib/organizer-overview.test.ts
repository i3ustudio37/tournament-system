import { describe, expect, it } from 'vitest';
import type { OrganizerFlowDivision } from './organizer-flow';
import { overviewMissingItem, overviewRoster } from './organizer-overview';

const division: OrganizerFlowDivision = {
  id: 'division', divisionOrder: 1, name: '全齡組',
  teamCount: 28, stageCount: 2, matchCount: 0, completedMatchCount: 0,
  drawState: 'drawn', rosterConfirmed: true, scheduleGenerated: false,
};

describe('overview roster', () => {
  it.each([false, undefined])('keeps a roster with teams pending when confirmation is %s', (rosterConfirmed) => {
    const pending = { ...division, rosterConfirmed };
    expect(overviewRoster(pending)).toEqual({ done: false, label: '28 隊 · 未確認', missing: '名單未確認' });
    expect(overviewMissingItem({ ...pending, missingItems: ['缺賽程'] })).toBe('名單未確認');
  });

  it('prioritizes the empty roster and advances to the next missing item after confirmation', () => {
    expect(overviewRoster({ ...division, teamCount: 0 })).toEqual({ done: false, label: '0 隊', missing: '尚無隊伍' });
    expect(overviewRoster(division)).toEqual({ done: true, label: '28 隊', missing: null });
    expect(overviewMissingItem(division)).toBe('缺賽程');
    expect(overviewMissingItem({ ...division, missingItems: ['缺比賽日或場地', '缺賽程'] })).toBe('缺比賽日或場地');
  });
});
