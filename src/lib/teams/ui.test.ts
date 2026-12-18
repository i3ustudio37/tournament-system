import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PreviewTable } from '@/app/(app)/t/[id]/teams/PreviewTable';
import type { ImportPreview } from './types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import { TeamRosterRow } from '@/app/(app)/t/[id]/teams/TeamRosterRow';
import { PrintRosterSheet } from '@/app/(app)/t/[id]/teams/PrintRosterSheet';
import { teamsFingerprint } from '@/app/(app)/t/[id]/teams/fingerprint';

describe('import preview presentation', () => {
  it('keeps rejected spreadsheet rows and column errors visible beside accepted rows', () => {
    const preview: ImportPreview = {
      rows: [{ rowNumber: 2, divisionName: '公開組', name: '甲隊', org: null, seed: 1, ...EMPTY_TEAM_STAFF }],
      issues: [{ rowNumber: 3, column: '隊伍名稱', severity: 'error', message: '第 3 列隊名必填' }],
      importable: false, newDivisions: [],
    };
    const html = renderToStaticMarkup(createElement(PreviewTable, { preview }));
    expect(html).toContain('甲隊');
    expect(html).toContain('第 3 列隊名必填');
    expect(html).toContain('不會匯入');
    expect(html.match(/<tr/g)).toHaveLength(3);
    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label=');
    expect(html).toContain('<caption');
  });
});

describe('roster rows (#4)', () => {
  const team = {
    id: 'a', teamNo: 1, name: '台北磐石', org: '雲光市滾球運動協會', seed: 1,
    ...EMPTY_TEAM_STAFF, leader: '風虹君', member1: '風松君', member2: '海葉君',
  };

  it('shows a compact row whose chevron is a collapsed button controlling the detail row', () => {
    const html = renderToStaticMarkup(createElement('table', null,
      createElement(TeamRosterRow, { team, controls: createElement('span', null, 'CONTROLS') })));

    const button = html.match(/<button[^>]*aria-expanded[^>]*>/)?.[0] ?? '';
    expect(button).toContain('type="button"');
    expect(button).toContain('aria-expanded="false"');
    const controls = button.match(/aria-controls="([^"]+)"/)?.[1];
    expect(html).toMatch(new RegExp(`<tr id="${controls}"[^>]*hidden`));
    expect(html).toContain('風松君、海葉君');
  });

  it('expands to staff, seed and all four member slots, with a dash for blanks', () => {
    const html = renderToStaticMarkup(createElement('table', null,
      createElement(TeamRosterRow, { team, defaultOpen: true, controls: createElement('span', null, 'CONTROLS') })));

    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toMatch(/<tr[^>]*hidden/);
    for (const label of ['領隊', '管理', '教練', '種子序', '隊員 1', '隊員 2', '隊員 3', '隊員 4']) {
      expect(html).toContain(`<dt>${label}</dt>`);
    }
    expect(html.match(/>—<\/dd>/g)).toHaveLength(4);
    expect(html).toContain('CONTROLS');
  });

  it('prints 17 teams in team number order as a list for measured pagination', () => {
    const teams = Array.from({ length: 17 }, (_, index) => ({ ...team, id: `team-${17 - index}`, teamNo: 17 - index,
      name: '北海岸跨校社區全民體育石球聯合代表隊', member3: '海青君', member4: '風竹君' }));
    const html = renderToStaticMarkup(createElement(PrintRosterSheet, {
      tournamentName: '測試盃', divisionName: '公開組', teams,
    }));

    const print = html.split('data-print-document=""')[1];
    expect(print).not.toContain('<table');
    expect(print.match(/data-print-page=""/g)).toHaveLength(1);
    expect(Array.from(print.matchAll(/<li[^>]+data-print-roster-team="team-(\d+)"/g), ([, number]) => Number(number)))
      .toEqual(Array.from({ length: 17 }, (_, index) => index + 1));
    expect(print).toContain('>北海岸跨校社區全民體…</span>');
    expect(print).toContain('>雲光市滾球運動協會</span>');
    expect(print).toContain('>風松君</span><span>海葉君</span><span>海青君</span><span>風竹君</span>');
    expect(print).toContain('>領隊</span><span>風虹君</span>');
    expect(print.match(/>種子 1<\/span>/g)).toHaveLength(17);
  });

  it('keeps an English team name and omits placeholder names, labels and empty seeds', () => {
    const html = renderToStaticMarkup(createElement(PrintRosterSheet, {
      tournamentName: '測試盃', divisionName: '公開組',
      teams: [{ ...team, name: 'NOVA Knights', org: '無', seed: null,
        leader: '無', manager: '無', coach: '無', member1: '無', member2: 'Pierre Luc', member3: '無', member4: '無' }],
    }));
    const print = html.split('data-print-document=""')[1];
    expect(print).toContain('>NOVA Knights</span>');
    expect(print).toContain('>Pierre Luc</span>');
    for (const absent of ['無', '領隊', '管理', '教練', '種子']) expect(print).not.toContain(absent);
  });

  it('fingerprints staff names, so editing only a coach registers as a change', () => {
    expect(teamsFingerprint([team])).not.toBe(teamsFingerprint([{ ...team, coach: '海藍君' }]));
    expect(teamsFingerprint([team])).not.toBe(teamsFingerprint([{ ...team, member4: '風竹君' }]));
  });

  it('shows staff in the import preview, with a staff warning beside it', () => {
    const preview: ImportPreview = {
      rows: [{ rowNumber: 2, divisionName: '公開組', name: '甲隊', org: null, seed: 1,
        ...EMPTY_TEAM_STAFF, coach: '海藍君', member1: '風松君' }],
      issues: [{ rowNumber: 2, column: '領隊', severity: 'warning', message: '領隊的姓名不可包含控制字元。' }],
      importable: true, newDivisions: [],
    };
    const html = renderToStaticMarkup(createElement(PreviewTable, { preview }));

    expect(html).toContain('隊職員');
    expect(html).toContain('教練 海藍君 · 隊員 風松君');
    expect(html).toContain('領隊的姓名不可包含控制字元。');
    expect(html.indexOf('>單位<')).toBeLessThan(html.indexOf('>隊伍名稱<'));
  });
});
