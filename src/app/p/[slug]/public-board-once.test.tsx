import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import type { PublicBoard as PublicBoardData } from '@/lib/public/read';
import { PublicBoard } from './PublicBoard';
import { dateOf } from './phone/test-helpers';

// The pieces that must exist exactly once per page are replaced by markers.
vi.mock('./LiveStatus', () => ({ LiveStatus: () => <i data-probe="LiveStatus" /> }));
vi.mock('./OfflineSnapshot', () => ({ BoardOfflineSnapshot: () => <i data-probe="BoardOfflineSnapshot" /> }));
vi.mock('./BoardFollows', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./BoardFollows')>()),
  BoardFollowsProvider: ({ children }: { children?: React.ReactNode }) => <><i data-probe="BoardFollowsProvider" />{children}</>,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/p/2026-open-k3m9px',
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});

const board = {
  ...fixtureBoard(),
  announcements: [{ id: 'a1', body: '公告', createdAt: '2026-08-01T01:00:00.000Z' }],
} as unknown as PublicBoardData;

function render(props: { viewer?: boolean; preview?: boolean; view?: string }) {
  return renderToStaticMarkup(
    <PublicBoard
      board={board}
      query={props.view ? { view: props.view } : {}}
      basePath="/p/2026-open-k3m9px"
      now={dateOf(board.readAt)}
      viewer={props.viewer}
      preview={props.preview}
    />,
  );
}

const count = (html: string, name: string) => html.split(`data-probe="${name}"`).length - 1;

describe('the published board mounts its live parts once', () => {
  it.each(['now', 'schedule', 'bracket', 'standings', 'info'])('%s: one poller, one offline snapshot, one follows provider, phone shell present', (view) => {
    const html = render({ viewer: true, view });
    expect(count(html, 'LiveStatus')).toBe(1);
    expect(count(html, 'BoardOfflineSnapshot')).toBe(1);
    expect(count(html, 'BoardFollowsProvider')).toBe(1);
    expect(html.split('data-phone-header').length - 1).toBe(1);
    expect(html.split('data-phone-tab-bar').length - 1).toBe(1);
  });

  it.each(['now', 'schedule', 'bracket', 'standings', 'info'])('%s: no element id appears twice', (view) => {
    const ids = [...render({ viewer: true, view }).matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
    expect(repeated).toEqual([]);
    expect(ids).toContain('phone-tab-now');
    expect(ids).toContain('public-tab-now');
  });

  it('the old header and tab bar stay in the HTML for wide screens and are marked for the phone to hide', () => {
    const html = render({ viewer: true });
    expect(html).toContain('data-phone-hidden');
    expect(html).toContain('data-tab-bar');
  });

  it('the organizer preview keeps the old layout at every width', () => {
    const html = render({ viewer: false, preview: true });
    expect(html).not.toContain('data-phone-header');
    expect(html).not.toContain('data-phone-tab-bar');
    expect(count(html, 'LiveStatus')).toBe(0);
  });

  it('not a viewer page: no phone shell', () => {
    const html = render({ viewer: false });
    expect(html).not.toContain('data-phone-header');
  });
});
