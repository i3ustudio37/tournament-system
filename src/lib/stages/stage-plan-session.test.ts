import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import {
  parseStagePlanSession,
  stagePlanLeavePhase,
  stagePlanSessionKey,
} from '@/app/(app)/t/[id]/stages/stage-plan-session';
import { createStagePlanPreset } from './stage-plan';

const tournamentId = '10000000-0000-4000-8000-000000000001';
const divisionId = '20000000-0000-4000-8000-000000000001';
const otherDivisionId = '20000000-0000-4000-8000-000000000002';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({ applyStagePlan: vi.fn() }));

describe('tab-local stage plan draft', () => {
  it('scopes the key to tournament and division and keeps the original revision', () => {
    expect(stagePlanSessionKey(tournamentId, divisionId)).not.toBe(
      stagePlanSessionKey(tournamentId, otherDivisionId),
    );
    const draft = createStagePlanPreset('qualifying-final', divisionId, 7, 8);
    const baseline = { revision: 7, stages: [], matchCount: 0, currentDraws: [], rosterCount: 8 };
    expect(parseStagePlanSession(JSON.stringify({ draft, baseline }), divisionId)).toEqual({ draft, baseline });
    expect(parseStagePlanSession(JSON.stringify(draft), divisionId)).toEqual({ draft, baseline: null });
    expect(parseStagePlanSession(JSON.stringify(draft), otherDivisionId)).toBeNull();
  });

  it('restores the empty custom draft but rejects malformed or extra fields', () => {
    const empty = { divisionId, expectedRevision: 3, stages: [] };
    const baseline = { revision: 3, stages: [], matchCount: 0, currentDraws: [], rosterCount: 8 };
    expect(parseStagePlanSession(JSON.stringify({ draft: empty, baseline }), divisionId)).toEqual({ draft: empty, baseline });
    expect(parseStagePlanSession(JSON.stringify(empty), divisionId)).toEqual({ draft: empty, baseline: null });
    expect(parseStagePlanSession(JSON.stringify({ ...empty, surprise: true }), divisionId)).toBeNull();
    expect(parseStagePlanSession(JSON.stringify({ ...empty, expectedRevision: -1 }), divisionId)).toBeNull();
    expect(parseStagePlanSession('{', divisionId)).toBeNull();
  });

  it('rejects a corrupted non-empty draft through the shared action parser', () => {
    const draft = createStagePlanPreset('qualifying-final', divisionId, 7, 8);
    const stages = [{ ...draft.stages[0], config: { ...draft.stages[0].config, pointsToWin: '13' } }];
    expect(parseStagePlanSession(JSON.stringify({ ...draft, stages }), divisionId)).toBeNull();
  });

  it('blocks discarding while an apply is pending or its successful result is settling', () => {
    const base = { dirty: true, savedAt: null, settledSavedAt: null, saveError: null };
    expect(stagePlanLeavePhase({ ...base, pending: true })).toBe('saving');
    expect(stagePlanLeavePhase({ ...base, pending: false, savedAt: 8, settledSavedAt: 7 })).toBe('saving');
    expect(stagePlanLeavePhase({ ...base, pending: false, saveError: '套用失敗' })).toBe('draft');
    expect(stagePlanLeavePhase({ ...base, pending: false, dirty: false, savedAt: 8 })).toBe('saved');
  });

  it('shows the four 474 starting tiles and keeps older presets under 更多起點', () => {
    const html = renderToStaticMarkup(createElement(StagePlanEditor, {
      tournamentId,
      divisionId,
      divisionName: '公開組',
      rosterCount: 12,
      expectedRevision: 7,
      initialStages: [],
      locked: false,
      previewOnly: true,
    }));
    expect(html).toContain('預賽分組循環＋決賽單敗');
    expect(html).toContain('預賽分組雙敗＋決賽單敗');
    expect(html).toContain('單一循環');
    expect(html).toContain('自己排階段');
    expect(html).toContain('12 隊分 4 組、每組 3 隊循環取 2 → 8 強單敗淘汰');
    expect(html).toContain('12 隊分 4 組、每組 3 隊打雙敗取 2 → 8 強單敗淘汰');
    expect(html).not.toContain('點選後會取代目前流程');
    expect(html).toContain('<summary>更多起點</summary>');
    expect(html).toContain('只有淘汰');
    expect(html).toContain('預賽 → 決賽');
    expect(html).toContain('預賽 → 複賽 → 決賽');
  });

  it('keeps the preset drawer closed when stages exist and opens it via 套用賽制', () => {
    const draft = createStagePlanPreset('qualifying-final', divisionId, 7, 12);
    const closedHtml = renderToStaticMarkup(createElement(StagePlanEditor, {
      tournamentId,
      divisionId,
      divisionName: '公開組',
      rosterCount: 12,
      expectedRevision: 7,
      initialStages: [...draft.stages],
      locked: false,
      previewOnly: true,
    }));
    expect(closedHtml).toContain('套用賽制');
    expect(closedHtml).not.toContain('點選後會取代目前流程');

    const menuHtml = renderToStaticMarkup(createElement(StagePlanEditor, {
      tournamentId,
      divisionId,
      divisionName: '公開組',
      rosterCount: 12,
      expectedRevision: 7,
      initialStages: [...draft.stages],
      initialApplyMenuOpen: true,
      locked: false,
      previewOnly: true,
    }));
    expect(menuHtml).toContain('更換範本');
  });

  it('starts an empty plan with six format cards and a plain hint instead of an error', () => {
    const html = renderToStaticMarkup(createElement(StagePlanEditor, {
      tournamentId, divisionId, divisionName: '公開組', rosterCount: 12, expectedRevision: 7,
      initialStages: [], locked: false, previewOnly: true,
    }));
    expect(html.match(/aria-label="將「[^」]+」加到流程最後"/g)).toHaveLength(6);
    expect(html).toContain('把上方的賽制拖到這裡，新增第一個階段');
    expect(html).toContain('12 隊');
    expect(html).not.toContain('階段規劃尚未完成');
    expect(html).not.toContain('前移');
  });

  it('explains that a draw snapshot locks the plan when no matches remain', () => {
    const html = renderToStaticMarkup(createElement(StagePlanEditor, {
      tournamentId,
      divisionId,
      divisionName: '公開組',
      rosterCount: 4,
      expectedRevision: 7,
      initialStages: [],
      locked: true,
      hasScheduledMatches: false,
      previewOnly: true,
    }));

    expect(html).toContain('已完成抽籤，完整規劃已鎖定');
    expect(html).toContain('目前只可修改階段名稱，以及尚無比分階段的比序。');
    expect(html).not.toContain('已有賽程，完整規劃已鎖定');
  });

  it('uses the scheduled-matches lock reason when matches remain', () => {
    const html = renderToStaticMarkup(createElement(StagePlanEditor, {
      tournamentId,
      divisionId,
      divisionName: '公開組',
      rosterCount: 4,
      expectedRevision: 7,
      initialStages: [],
      locked: true,
      hasScheduledMatches: true,
      previewOnly: true,
    }));

    expect(html).toContain('已有賽程，完整規劃已鎖定');
    expect(html).toContain('目前只可修改階段名稱，以及尚無比分階段的比序。');
  });
});

describe('tab-local stage plan draft — #67 Swiss ranking', () => {
  it('restores a Swiss stage carrying a swiss-v1 rule', async () => {
    const { defaultStageConfig } = await import('./config');
    const draft = {
      divisionId,
      expectedRevision: 3,
      stages: [{
        clientKey: 'swiss',
        existingStageId: null,
        name: '瑞士制',
        config: { ...defaultStageConfig('swiss'), tiebreakRule: 'swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half' },
      }],
    };
    expect(parseStagePlanSession(JSON.stringify(draft), divisionId)?.draft.stages[0].config.tiebreakRule)
      .toBe('swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half');
    const bad = { ...draft, stages: [{ ...draft.stages[0], config: { ...draft.stages[0].config, tiebreakRule: 'h2h-ratio-v1' } }] };
    expect(parseStagePlanSession(JSON.stringify(bad), divisionId)).toBeNull();
  });
});
