import '@/lib/configured-deployment.fixture';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flyerIntro, flyerStages, flyerStageSummaries } from '@/app/style-check/print/flyer/fixture';
import type { StageRecord } from '@/lib/stages/types';

const { owner, loadSnapshot, notFound, redirect } = vi.hoisted(() => ({
  owner: vi.fn(),
  loadSnapshot: vi.fn(),
  notFound: vi.fn(() => { throw new Error('not_found'); }),
  redirect: vi.fn(() => { throw new Error('redirected'); }),
}));
vi.mock('next/navigation', () => ({ notFound, redirect }));
vi.mock('@/lib/intro/owner-read', () => ({ readOwnerIntro: owner }));
vi.mock('@/lib/organizer-flow-data', () => ({ loadTournamentRenderSnapshot: loadSnapshot }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'fixture-owner' }) }));

import Page, { metadata } from '@/app/(app)/t/[id]/intro/poster/page';
import { IntroPosterSheet } from '@/app/(app)/t/[id]/intro/poster/IntroPosterSheet';

const id = 'a3573000-0000-4000-8000-000000000010';
const render = () => Page({ params: Promise.resolve({ id }) });

describe('owner introduction poster', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('returns not-found for a non-owner', async () => {
    owner.mockResolvedValueOnce(null);
    await expect(render()).rejects.toThrow('not_found');
    expect(redirect).not.toHaveBeenCalled();
    expect(loadSnapshot).not.toHaveBeenCalled();
  });

  it('returns to the introduction settings when there is no effective publication', async () => {
    owner.mockResolvedValueOnce({ public: false });
    await expect(render()).rejects.toThrow('redirected');
    expect(redirect).toHaveBeenCalledWith(`/t/${id}?step=resources&sub=intro`);
    expect(loadSnapshot).not.toHaveBeenCalled();
  });

  it('can render while the introduction is public and the scores are private', async () => {
    const intro = flyerIntro;
    owner.mockResolvedValueOnce({ public: true, intro });
    loadSnapshot.mockResolvedValueOnce({
      schedule: { divisions: [{ id: 'open', name: '公開組', divisionOrder: 1 }] },
      stages: [...flyerStages].reverse(),
    });
    const sheet = await render();
    expect(loadSnapshot).toHaveBeenCalledWith(id, 'fixture-owner');
    expect(sheet.props).toEqual({
      tournamentId: id,
      intro,
      stageSummaries: flyerStageSummaries.map(({ id, name, displayFormatLabel, formatLine }) => ({
        id, name, displayFormatLabel, formatLine,
      })),
    });
    expect(metadata.robots).toEqual({ index: false, follow: false });
    const html = renderToStaticMarkup(sheet);
    expect(html).toMatch(/data-intro-hero="true".*賽制摘要.*預賽 · 瑞士制.*決賽 · 單敗淘汰.*公開連結 QR code.*\/p\/starfield-open\/intro/);
    expect(html).toContain('<h4>預賽 · 瑞士制</h4>');
    expect(html).toContain('<h4>決賽 · 單敗淘汰</h4>');
    expect(html).toContain(flyerStageSummaries[0].formatLine);
    expect(html).toContain('每輪和成績相近的隊伍對戰，不會碰到同一隊兩次；輸了不淘汰，打完全部輪次依成績排名。');
    expect(html).toContain(flyerStageSummaries[1].formatLine);
    expect(html.match(/data-print-page=""/g)).toHaveLength(1);
  });

  it('prints the web descriptions for grouped and regular double elimination', async () => {
    const [qualifying, final] = flyerStages;
    const stages: StageRecord[] = [
      {
        ...qualifying, format: 'group_double_elim',
        config: { ...qualifying.config, format: 'group_double_elim', groupCount: 2 },
      },
      {
        ...final, format: 'double_elim',
        config: { ...final.config, format: 'double_elim' },
      },
    ];
    owner.mockResolvedValueOnce({ public: true, intro: flyerIntro });
    loadSnapshot.mockResolvedValueOnce({
      schedule: { divisions: [{ id: 'open', name: '公開組', divisionOrder: 1 }] },
      stages,
    });

    const html = renderToStaticMarkup(await render());
    expect(html).toContain('<h4>預賽 · 分組雙敗淘汰</h4><p>各組各打雙敗淘汰，輸兩場才淘汰；勝部冠軍為分組第 1 名，敗部冠軍為分組第 2 名，不打冠軍賽。</p>');
    expect(html).toContain('<h4>決賽 · 雙敗淘汰</h4><p>輸兩場才淘汰；勝部冠軍和敗部冠軍打冠軍賽。</p>');
  });

  it('prefixes each stage heading with its division name when a tournament has multiple divisions', async () => {
    const qualifying = flyerStages[0];
    owner.mockResolvedValueOnce({ public: true, intro: flyerIntro });
    loadSnapshot.mockResolvedValueOnce({
      schedule: { divisions: [
        { id: 'women', name: '女子組', divisionOrder: 2 },
        { id: 'open', name: '公開組', divisionOrder: 1 },
      ] },
      stages: [{ ...qualifying, id: 'women-qualifying', divisionId: 'women' }, qualifying],
    });

    const html = renderToStaticMarkup(await render());
    expect(html.match(/<h4>[^<]+<\/h4>/g)).toEqual([
      '<h4>公開組 · 預賽 · 瑞士制</h4>',
      '<h4>女子組 · 預賽 · 瑞士制</h4>',
    ]);
  });

  it('continues long formats while keeping the hero and QR together on the first page', () => {
    const stageSummaries = Array.from({ length: 16 }, (_, index) => ({
      ...flyerStageSummaries[0], id: `stage-${index}`, name: `第 ${index + 1} 階段`,
    }));
    const html = renderToStaticMarkup(createElement(IntroPosterSheet, { tournamentId: id, intro: flyerIntro, stageSummaries }));
    expect(html.match(/data-print-page=""/g)?.length).toBeGreaterThan(1);
    expect(html.match(/data-intro-hero="true"/g)).toHaveLength(1);
    expect(html.match(/aria-label="公開連結 QR code"/g)).toHaveLength(1);
    expect(html).toContain('第 16 階段 · 瑞士制');
  });

  it('still renders a flyer with no planned stages', async () => {
    owner.mockResolvedValueOnce({ public: true, intro: flyerIntro });
    loadSnapshot.mockResolvedValueOnce({ schedule: { divisions: [] }, stages: [] });
    const html = renderToStaticMarkup(await render());
    expect(html).toContain('aria-label="公開連結 QR code"');
    expect(html).not.toContain('賽制摘要');
  });

  it('reserves space for the largest title and venue before placing stage descriptions', () => {
    const intro = { ...flyerIntro, name: '月'.repeat(120), venue: '光'.repeat(200) };
    const html = renderToStaticMarkup(createElement(IntroPosterSheet, { tournamentId: id, intro, stageSummaries: flyerStageSummaries }));
    const [, firstPage, secondPage] = html.split('data-print-page=""');
    expect(firstPage).toContain('公開連結 QR code');
    expect(firstPage).not.toContain('賽制摘要');
    expect(secondPage).toContain('決賽 · 單敗淘汰');
  });
});
