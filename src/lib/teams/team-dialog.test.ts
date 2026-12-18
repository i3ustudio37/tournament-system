import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/*
 * The dialog only renders while open, and open is derived from the action
 * state. Without a DOM the hook cannot be driven, so `useActionState` reports
 * a failed save — which keeps the dialog open — and the mocked ProductDialog
 * renders its title, children and footer as plain markup.
 */
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useActionState(_action: unknown, initial: Record<string, unknown>) {
      return [{ ...initial, error: '請重試。' }, vi.fn(), false];
    },
  };
});
vi.mock('@/components/ProductDialog', () => ({
  ProductDialog: ({ title, children, footer }: { title: ReactNode; children?: ReactNode; footer?: ReactNode }) =>
    createElement('mock-dialog', null, createElement('h2', null, title), children, footer),
}));
vi.mock('@/app/(app)/t/[id]/teams/actions', () => ({ addTeam: vi.fn(), editTeam: vi.fn() }));

import { TEAM_DIALOG_PUBLIC_NOTICE, TeamDialog, teamDialogView, type EditableTeam } from '@/app/(app)/t/[id]/teams/TeamDialog';
import { TEAM_STAFF_FIELDS } from './staff';

const team: EditableTeam = {
  id: '00000000-0000-4000-8000-000000000001',
  teamNo: 3,
  name: '台北磐石',
  org: '雲光市滾球運動協會',
  seed: 2,
  leader: '風虹君',
  manager: null,
  coach: '海藍君',
  member1: '風松君',
  member2: '海葉君',
  member3: null,
  member4: null,
};

function render(props: { team?: EditableTeam | null; isPublished?: boolean }) {
  return renderToStaticMarkup(createElement(TeamDialog, {
    tournamentId: 't', divisionId: 'd', divisionName: '公開組', ...props,
    trigger: (open: () => void) => createElement('button', { type: 'button', onClick: open }, '開啟'),
  }));
}

/** The `<input>` tag for one field name. */
function input(html: string, name: string): string {
  return html.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))?.[0] ?? '';
}

describe('TeamDialog', () => {
  it('adds a team with the public-data notice and every field in order', () => {
    const html = render({});

    expect(TEAM_DIALOG_PUBLIC_NOTICE).toBe('以下資料都會顯示在公開頁，任何人不用登入都看得到。');
    expect(html).toContain(TEAM_DIALOG_PUBLIC_NOTICE);
    expect(html).toContain('新增隊伍 · 公開組');
    expect(html).not.toContain('name="teamId"');

    const order = ['org', 'name', ...TEAM_STAFF_FIELDS, 'seed'].map((name) => html.indexOf(`name="${name}"`));
    expect(order.every((position) => position > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('edits a team with every staff field pre-filled, so a save never clears one', () => {
    const html = render({ team });

    expect(html).toContain('編輯「台北磐石」');
    expect(html).toContain(TEAM_DIALOG_PUBLIC_NOTICE);
    expect(html).toContain(`name="teamId" value="${team.id}"`);
    for (const field of TEAM_STAFF_FIELDS) {
      const tag = input(html, field);
      expect(tag).not.toBe('');
      expect(tag).not.toContain('disabled');
      expect(tag).toContain(`value="${team[field] ?? ''}"`);
    }
  });

  it('after publication still sends every name, and sends the seed only as a hidden copy', () => {
    const html = render({ team, isPublished: true });

    for (const field of TEAM_STAFF_FIELDS) expect(input(html, field)).not.toContain('disabled');
    expect(input(html, 'name')).not.toContain('disabled');
    expect(input(html, 'org')).not.toContain('disabled');
    expect(html.match(/<input[^>]*type="number"[^>]*>/)?.[0]).toContain('disabled');
    expect(html).toContain('type="hidden" name="seed" value="2"');
    expect(html).toContain('隊伍名稱、單位與隊職員姓名仍可修改');
  });
});

describe('teamDialogView', () => {
  const failed = { error: '隊名重複。', savedAt: null, imported: 0 };

  it('shows a failure that came back while the dialog was open', () => {
    const opened = { error: null, savedAt: null, imported: 0 };
    expect(teamDialogView(failed, opened)).toEqual({ open: true, error: '隊名重複。' });
  });

  it('starts clean when reopened after a failed save was cancelled (#48)', () => {
    // Reopening captures the state that still holds the old failure.
    expect(teamDialogView(failed, failed)).toEqual({ open: true, error: null });
  });

  it('is closed while nobody has opened it, and closes on a successful save', () => {
    expect(teamDialogView(failed, undefined).open).toBe(false);
    const opened = { error: null, savedAt: 1, imported: 0 };
    expect(teamDialogView({ error: null, savedAt: 2, imported: 0 }, opened).open).toBe(false);
  });
});
