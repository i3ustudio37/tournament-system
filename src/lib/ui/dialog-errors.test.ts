// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * Every save-type dialog should hand its failure to its dialog's `error`
 * slot (pinned above the footer and focused) instead of a FormError at the end
 * of the scrolling body. The real hook state cannot be driven without a DOM,
 * so `useActionState` reports a failed save, and the mocked ProductDialog or
 * real ConfirmDialog sheet renders the pinned `data-dialog-error` slot.
 */
const ERROR = '伺服器拒絕了這次儲存。';
const harness = vi.hoisted(() => ({
  /** Opens every `useState(false)` flag: dialogs, acknowledgements, "show error". */
  forceFlags: false,
  /** Runs effects during the static render so dialog-control callbacks fire. */
  runEffects: false,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useActionState(_action: unknown, initial: Record<string, unknown>) {
      // The import preview is the one state that is not a write result.
      const state = 'preview' in initial
        ? { error: null, preview: { rows: [], issues: [], importable: true, newDivisions: [] }, blocked: null, at: 1 }
        : { ...initial, error: ERROR };
      return [state, vi.fn(), false];
    },
    useState(initial: unknown) {
      const result = actual.useState(initial);
      return harness.forceFlags && initial === false ? [true, result[1]] : result;
    },
    useEffect(effect: () => void, deps?: unknown[]) {
      if (harness.runEffects) effect();
      else actual.useEffect(effect, deps);
    },
  };
});
vi.mock('@/components/ProductDialog', () => ({
  ProductDialog: ({ title, children, footer, error }: { title: ReactNode; children?: ReactNode; footer?: ReactNode; error?: string | null }) =>
    createElement('mock-dialog', { 'data-error': error ?? '' }, createElement('h2', null, title), children, footer),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  adjustStageAndSchedule: vi.fn(),
  adjustStageDrawAtSetup: vi.fn(),
  applyStagePlan: vi.fn(),
  changeStageStructure: vi.fn(),
  clearStageDraw: vi.fn(),
  drawStageAtSetup: vi.fn(),
  editStage: vi.fn(),
  previewStageStructureChange: vi.fn(),
  redrawStage: vi.fn(),
  removeStage: vi.fn(),
  reorderStage: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/teams/actions', () => ({
  confirmImport: vi.fn(),
  editTeam: vi.fn(),
  previewImport: vi.fn(),
  removeTeam: vi.fn(),
}));

import { StageAdjustDialog } from '@/app/(app)/t/[id]/stages/StageAdjustDialog';
import { StageRedrawDialog, type StageRedrawData } from '@/app/(app)/t/[id]/stages/StageRedrawDialog';
import { ImportPanel, type ImportDialogControls } from '@/app/(app)/t/[id]/teams/ImportPanel';
import { TeamControls } from '@/app/(app)/t/[id]/teams/TeamControls';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import type { DrawSnapshot } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';

interface RenderedDialog { title: string; error: string; text: string }

/** Each mocked dialog's title, `error` prop and visible text. */
function dialogs(html: string): RenderedDialog[] {
  return [...html.matchAll(/<mock-dialog data-error="([^"]*)"><h2>([\s\S]*?)<\/h2>([\s\S]*?)<\/mock-dialog>/g)]
    .map(([, error, title, body]) => ({ title: stripTags(title), error, text: stripTags(body) }));
}

function stripTags(html: string) {
  return html.replace(/<[^>]*>/g, '');
}

function dialogTitled(html: string, title: string) {
  const found = dialogs(html).find((dialog) => dialog.title.includes(title));
  if (!found) throw new Error(`no dialog titled ${title}: ${dialogs(html).map((dialog) => dialog.title).join(' / ')}`);
  return found;
}

function expectPinnedError(dialog: RenderedDialog) {
  expect(dialog.error).toBe(ERROR);
  expect(dialog.text).not.toContain(ERROR);
  expect(dialog.text).not.toContain('操作未完成');
}

function expectSheetPinnedErrorInContainer(rootEl: Element, title: string) {
  const dialog = [...rootEl.querySelectorAll<HTMLElement>('[role="dialog"]')].find((el) => el.textContent?.includes(title));
  expect(dialog).toBeTruthy();
  const errorSlot = dialog!.querySelector<HTMLElement>('[data-dialog-error]')!;
  expect(errorSlot).toBeTruthy();
  expect(errorSlot.getAttribute('tabindex')).toBe('-1');
  expect(errorSlot.textContent).toContain('操作未完成');
  expect(errorSlot.textContent).toContain(ERROR);
  expect(errorSlot.querySelector('[role="alert"]')).toBeTruthy();
  const footer = dialog!.querySelector<HTMLElement>('[data-footer-compact]')!;
  expect(footer).toBeTruthy();
  expect(errorSlot.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

const snapshot: DrawSnapshot = {
  version: 1,
  kind: 'groups',
  method: 'random',
  sameUnit: 'allow',
  groupCount: 1,
  inputTeamIds: ['a', 'b'],
  groups: [['a', 'b']],
};
const teams = [{ id: 'a', name: '北投石虎', org: null }, { id: 'b', name: '內湖追風', org: null }];
const stages = [{
  id: 's', divisionId: 'd', stageOrder: 1, name: '預賽', format: 'round_robin' as const,
  config: defaultStageConfig('round_robin'), status: 'active' as const,
}];
const redrawData: StageRedrawData = {
  stageId: 's',
  stageOrder: 1,
  format: 'round_robin',
  entrantCount: 2,
  drawVersion: 1,
  snapshot,
  teams,
  affectedStages: [],
  affectedMatchCount: 0,
  blockedMatchCount: 0,
  audits: [],
};

beforeEach(() => {
  harness.forceFlags = false;
  harness.runEffects = false;
});

describe('save errors pinned in the dialog error slot', () => {
  it('stage redraw dialog after the schedule exists', () => {
    harness.forceFlags = true;
    const html = renderToStaticMarkup(createElement(StageRedrawDialog, {
      tournamentId: 't', divisionId: 'd', stageName: '預賽', data: redrawData, stages, published: false, onSuccess: vi.fn(),
    }));
    const host = document.createElement('div');
    host.innerHTML = html;
    expectSheetPinnedErrorInContainer(host, '重新抽籤「預賽」');
  });

  it('stage redraw and clear-draw dialogs before the schedule exists', () => {
    harness.forceFlags = true;
    const html = renderToStaticMarkup(createElement(StageRedrawDialog, {
      tournamentId: 't', divisionId: 'd', stageName: '預賽', stages, published: false, onSuccess: vi.fn(),
      data: { ...redrawData, beforeSchedule: { drawState: 'current' } },
    }));
    const host = document.createElement('div');
    host.innerHTML = html;
    expectSheetPinnedErrorInContainer(host, '重新抽籤「預賽」');
    expectSheetPinnedErrorInContainer(host, '取消「預賽」的抽籤');
  });

  it('keeps the inline draw button error outside any dialog', () => {
    harness.forceFlags = true;
    const html = renderToStaticMarkup(createElement(StageRedrawDialog, {
      tournamentId: 't', divisionId: 'd', stageName: '預賽', stages, published: false, onSuccess: vi.fn(),
      data: { ...redrawData, snapshot: null, beforeSchedule: { drawState: 'none' } },
    }));
    const outside = stripTags(html.replace(/<mock-dialog[\s\S]*?<\/mock-dialog>/g, ''));
    expect(outside).toContain(ERROR);
  });

  it('stage adjustment confirmation dialog', () => {
    harness.forceFlags = true;
    const html = renderToStaticMarkup(createElement(StageAdjustDialog, {
      tournamentId: 't', divisionId: 'd', stageName: '預賽', stages, published: false,
      data: { stageId: 's', stageOrder: 1, drawVersion: 1, format: 'round_robin', snapshot, teams },
    }));
    expectPinnedError(dialogTitled(html, '確認手動調整'));
  });

  it('team edit dialog', () => {
    const html = renderToStaticMarkup(createElement(TeamControls, {
      tournamentId: 't', divisionId: 'd', hasStages: false,
      team: { id: 'a', name: '北投石虎', org: null, seed: null, teamNo: 1, ...EMPTY_TEAM_STAFF },
    }));
    expectPinnedError(dialogTitled(html, '編輯「北投石虎」'));
  });

  it('excel import reports the write error to its dialog instead of rendering it', () => {
    harness.forceFlags = true;
    harness.runEffects = true;
    const reported: ImportDialogControls[] = [];
    const html = renderToStaticMarkup(createElement(ImportPanel, {
      tournamentId: 't', divisionId: 'd', divisionsWithStages: [], inDialog: true,
      onDialogStateChange: (controls: ImportDialogControls) => reported.push(controls),
    }));
    expect(reported.at(-1)?.error).toBe(ERROR);
    expect(stripTags(html)).not.toContain(ERROR);
  });

  it('keeps the excel import write error inline on the stand-alone panel', () => {
    const html = renderToStaticMarkup(createElement(ImportPanel, {
      tournamentId: 't', divisionId: 'd', divisionsWithStages: [],
    }));
    expect(stripTags(html)).toContain(ERROR);
  });
});
