/** #199: the roster drops an all-empty 隊員 column, centres the expand control, and ends the flow at 賽制 only while the event is being set up. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TeamRoster } from '@/app/(app)/t/[id]/teams/TeamRoster';
import type { EditableTeam } from '@/app/(app)/t/[id]/teams/TeamDialog';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import { teamsNextStepVisible } from './flow';

const css = readFileSync(fileURLToPath(new URL('../../app/(app)/t/[id]/teams/teams.module.css', import.meta.url)), 'utf8');

const withMembers: EditableTeam = {
  id: 'a', teamNo: 1, name: '台北磐石', org: null, seed: 1, ...EMPTY_TEAM_STAFF, member1: '風松君',
} as EditableTeam;
const withoutMembers: EditableTeam = {
  id: 'b', teamNo: 2, name: '高雄鐵人', org: null, seed: 2, ...EMPTY_TEAM_STAFF,
} as EditableTeam;

function roster(teams: EditableTeam[]) {
  return renderToStaticMarkup(createElement(TeamRoster, { teams, divisionName: '公開組', renderControls: () => null }));
}

describe('teams roster presentation (issue 199)', () => {
  it('hides the 隊員 column when no team in the division has a member', () => {
    const html = roster([withoutMembers]);
    const screen = html.split('<table class="')[1] ?? '';

    expect(screen).not.toContain('>隊員<');
  });

  it('keeps the 隊員 column when at least one team has a member', () => {
    expect(roster([withoutMembers, withMembers])).toContain('>隊員<');
  });

  it('centres the summary cells vertically so the chevron lines up with the text', () => {
    expect(css).toMatch(/\.rosterSummary td \{[^}]*vertical-align: middle/);
  });
});

describe('teams flow next step (issue 199)', () => {
  it('offers 下一步：賽制 while the event is being set up', () => {
    expect(teamsNextStepVisible({ published: false })).toBe(true);
  });

  it('drops it once the event is published (a finished event is always published)', () => {
    expect(teamsNextStepVisible({ published: true })).toBe(false);
  });
});
