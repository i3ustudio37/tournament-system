// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PrintRosterSheet } from '@/app/(app)/t/[id]/teams/PrintRosterSheet';
import { PrintPage } from '@/ds';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import { PrintDocument, usePrintMeasurement } from './PrintDocument';

function Measure({ measured, commit }: { measured: () => void; commit: () => void }) {
  usePrintMeasurement(() => {
    measured();
    return commit;
  });
  return createElement('div', { id: 'measured-content' }, '賽程表');
}

it('shows ranges only when measuring produces multiple pages and stamps their breaks synchronously', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const measured = vi.fn();

  function Probe() {
    const [count, setCount] = useState(1);
    return createElement(PrintDocument, {
      measure: createElement(Measure, { measured, commit: () => setCount(3) }),
    },
      Array.from({ length: count }, (_, index) => createElement(PrintPage, {
        key: index, eventName: '2026 星芽盃', documentName: '賽程表',
        detail: '公開組', range: `場次 ${index + 1}`,
      }, '循環賽')),
    );
  }

  const text = (selector: string) => Array.from(host.querySelectorAll(selector), element => element.textContent);
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(host.querySelector('#measured-content')?.closest('.print-only')).toBeNull();
    expect(text('[data-print-range]:not([hidden])')).toEqual([]);
    await act(async () => {
      window.dispatchEvent(new Event('beforeprint'));
      expect(text('[data-print-range]:not([hidden])')).toEqual([' · 場次 1', ' · 場次 2', ' · 場次 3']);
      expect(host.querySelector('footer, [data-print-time], [data-print-page-number]')).toBeNull();
    });
    expect(measured).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll('[data-print-continuation]')).toHaveLength(2);
    expect(host.querySelectorAll('[data-print-page-break]')).toHaveLength(2);
    expect(host.textContent).not.toContain('接上頁');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('moves whole roster entries and takes the label from the first and last team on each measured page', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const teams = [10, 20, 30, 40, 50, 60].map((teamNo, index) => ({
    id: String(index), teamNo, name: `隊伍 ${teamNo}`, org: null, seed: null, ...EMPTY_TEAM_STAFF,
  }));
  const heights = [38, 48, 36, 48, 43, 50];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
    if (this.hasAttribute('data-roster-budget')) {
      return { height: this.closest('[data-print-continuation]') ? 130 : 90 } as DOMRect;
    }
    const team = this.dataset.printRosterTeam;
    return { height: team === undefined ? 0 : heights[Number(team)] } as DOMRect;
  });

  try {
    await act(async () => root.render(createElement(PrintRosterSheet, {
      tournamentName: '測試盃', divisionName: '公開組', teams: [...teams].reverse(),
    })));
    await act(async () => window.dispatchEvent(new Event('beforeprint')));
    const pages = [...host.querySelectorAll('[data-print-document] [data-print-page]')];
    expect(pages.map(page => Array.from(page.querySelectorAll('[data-print-roster-team]'),
      row => row.getAttribute('data-print-roster-team')))).toEqual([['0', '1'], ['2', '3', '4'], ['5']]);
    expect(pages.map(page => page.querySelector('[data-print-range]:not([hidden])')?.textContent))
      .toEqual([' · 編號 10–20', ' · 編號 30–50', ' · 編號 60']);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
