// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(),
}));

import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mountEditor(rosterCount = 12) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      createElement(StagePlanEditor, {
        tournamentId: '10000000-0000-4000-8000-000000000001',
        divisionId: '20000000-0000-4000-8000-000000000001',
        divisionName: 'U13',
        rosterCount,
        expectedRevision: 1,
        initialStages: [],
        locked: false,
        previewOnly: true,
      }),
    );
  });
  return container;
}

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
  }
  root = null;
  container?.remove();
  container = null;
});

function clickButtonByTitle(host: HTMLElement, title: string) {
  const buttons = [...host.querySelectorAll('button')];
  const target = buttons.find((button) => button.textContent?.includes(title));
  expect(target, `button with "${title}"`).toBeDefined();
  act(() => {
    target!.click();
  });
  return target!;
}

function openTemplatePicker(host: HTMLElement) {
  clickButtonByTitle(host, '套用賽制');
  clickButtonByTitle(host, '更換範本');
}

describe('StagePlanEditor starting template tiles', () => {
  it('populates two-stage draft when clicking the new group templates', () => {
    const host = mountEditor(12);

    clickButtonByTitle(host, '預賽分組循環＋決賽單敗');
    expect(host.querySelector('[aria-label="從範本開始"]')).toBeNull();
    openTemplatePicker(host);
    expect(host.querySelector('[aria-label="更換範本"] button[aria-pressed="true"]')?.textContent)
      .toContain('預賽分組循環＋決賽單敗');
    expect(host.querySelectorAll('[data-stage-card="true"]')).toHaveLength(2);
    expect(host.textContent).toContain('階段 1 · 12 隊');
    expect(host.textContent).toContain('分組循環 · 4 組');
    expect(host.textContent).toContain('每組取 2');
    expect(host.textContent).toContain('階段 2 · 8 隊');
    expect(host.textContent).toContain('單敗淘汰 · 8 強');
    expect(host.textContent).toContain('決定第 1–4 名');
    expect(host.textContent).toContain('20 場');

    clickButtonByTitle(host, '預賽分組雙敗＋決賽單敗');
    expect(host.querySelector('[aria-label="更換範本"]')).toBeNull();
    openTemplatePicker(host);
    const selected = [...host.querySelectorAll('[aria-label="更換範本"] button[aria-pressed="true"]')];
    expect(selected).toHaveLength(1);
    expect(selected[0].textContent).toContain('預賽分組雙敗＋決賽單敗');
    expect(host.querySelectorAll('[data-stage-card="true"]')).toHaveLength(2);
    expect(host.textContent).toContain('分組雙敗 · 4 組');
    expect(host.textContent).toContain('每組取 2');
  });

  it('supports single round robin, dashed custom tile, and legacy presets under 更多起點', () => {
    const host = mountEditor(12);

    clickButtonByTitle(host, '單一循環');
    expect(host.querySelectorAll('[data-stage-card="true"]')).toHaveLength(1);
    expect(host.textContent).toContain('階段 1 · 12 隊');
    expect(host.textContent).toContain('分組循環 · 1 組');
    expect(host.textContent).toContain('決定第 1–12 名');
    expect(host.textContent).toContain('66 場');

    openTemplatePicker(host);
    const customBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('自己排階段'),
    )!;
    expect(customBtn.style.borderStyle).toBe('dashed');
    act(() => {
      customBtn.click();
    });
    expect(host.querySelector('[aria-label="從範本開始"] button[aria-pressed="true"]')?.textContent).toContain('自己排階段');
    expect(host.querySelectorAll('[data-stage-card="true"]')).toHaveLength(0);

    clickButtonByTitle(host, '只有淘汰');
    expect(host.querySelectorAll('[data-stage-card="true"]')).toHaveLength(1);
    expect(host.textContent).toContain('單敗淘汰 · 12 強');
    expect(host.textContent).toContain('決定第 1–2 名');

    openTemplatePicker(host);
    clickButtonByTitle(host, '預賽 → 決賽');
    expect(host.querySelectorAll('[data-stage-card="true"]')).toHaveLength(2);

    openTemplatePicker(host);
    clickButtonByTitle(host, '預賽 → 複賽 → 決賽');
    expect(host.querySelectorAll('[data-stage-card="true"]')).toHaveLength(3);
  });
});
