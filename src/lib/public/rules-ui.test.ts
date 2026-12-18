/**
 * #14 公開頁的規程模式、資訊分頁與規程專頁（server render）。
 *
 * 規程模式只能畫 `get_public_rules_v1` 給的東西：沒有名單、賽程、排名、「我的隊伍」，
 * 也沒有會輪詢的 client 元件（以 `LiveStatus`／`MyTeamHighlight` 的標記確認）。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const page = vi.hoisted(() => ({ readPublicPage: vi.fn() }));
const rules = vi.hoisted(() => ({ readPublicRules: vi.fn() }));

vi.mock('@/lib/public/page-data', () => page);
vi.mock('@/lib/public/rules', () => rules);
vi.mock('@/lib/public/read', () => ({ getPublicTournament: vi.fn() }));
vi.mock('@/app/p/[slug]/LiveStatus', () => ({ LiveStatus: () => 'LIVE-STATUS-POLLER' }));
vi.mock('@/app/p/[slug]/MyTeamHighlight', () => ({ MyTeamHighlight: () => 'MY-TEAM-HIGHLIGHT' }));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NEXT_NOT_FOUND'); },
  useSearchParams: () => null,
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));

import BoardPage from '@/app/p/[slug]/page';
import RulesPage from '@/app/p/[slug]/rules/page';

import { fixtureBoard, fixtureRules } from './contract-fixture';

const SLUG = '2026-open-k3m9px';
const props = (view?: string) => ({
  params: Promise.resolve({ slug: SLUG }),
  searchParams: Promise.resolve(view === undefined ? {} : { view }),
});

async function boardPage(view?: string): Promise<string> {
  return renderToStaticMarkup(await BoardPage(props(view)));
}

describe('/p/[slug] — 規程模式 (unpublished, rules public)', () => {
  beforeEach(() => {
    page.readPublicPage.mockReset();
  });

  it('shows the rules with the note, and nothing from the board', async () => {
    page.readPublicPage.mockResolvedValue({ board: null, rules: fixtureRules() });

    const html = await boardPage();

    expect(html).toContain('2026 夏季公開賽');
    expect(html).toContain('賽程與名單尚未公布');
    expect(html).toContain('河濱滾球場');
    expect(html).toContain('2026 年 8 月 1 日');
    expect(html).toContain('lucide-calendar-days');
    expect(html).toContain('lucide-map-pin');
    for (const absent of ['LIVE-STATUS-POLLER', 'MY-TEAM-HIGHLIGHT', '我的隊伍', '甲隊', '隊職員名單', '公開賽況分頁', 'data-tab-bar', '選擇我的隊伍', '進行中', '完成場次']) {
      expect(html).not.toContain(absent);
    }
  });

  it('lists the chapters as <details>, the first one open, with 全部展開 and 下載 PDF', async () => {
    page.readPublicPage.mockResolvedValue({ board: null, rules: fixtureRules() });

    const html = await boardPage();
    const details = html.match(/<details[^>]*>/g) ?? [];

    expect(details).toHaveLength(fixtureRules().rendered.chapters.length);
    expect(details[0]).toContain('open');
    expect(details.slice(1).every((tag) => !tag.includes('open'))).toBe(true);
    expect(html).toContain('全部展開');
    expect(html).toContain(`href="/p/${SLUG}/rules"`);
    expect(html).toContain('下載 PDF');
    expect(html).toContain('在列印視窗選「另存為 PDF」');
  });

  it('links the registration URL safely and the strict email with mailto', async () => {
    page.readPublicPage.mockResolvedValue({ board: null, rules: fixtureRules() });

    const html = await boardPage();

    expect(html).toMatch(
      /<a href="https:\/\/forms\.example\.com\/summer-open" class="[^"]*" target="_blank" rel="noopener noreferrer nofollow">/,
    );
    expect(html).toContain('href="mailto:open@example.com.tw"');
  });

  it('renders organizer text as text, and an unsafe link or email as text only', async () => {
    const data = fixtureRules();
    data.rendered.chapters[0] = { ...data.rendered.chapters[0], body: '<script>alert(1)</script><img src=x onerror=alert(1)>' };
    data.source.registration = {
      ...data.source.registration!,
      url: 'javascript:alert(1)',
      contacts: [{ name: '王', phone: null, email: 'a@b.co?bcc=x@evil.com' }],
    };
    page.readPublicPage.mockResolvedValue({ board: null, rules: data });

    const html = await boardPage();

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('mailto:a@b.co');
  });

  it('hides the date range when chapter 四 is not visible, and the venue when the RPC sent none', async () => {
    const data = fixtureRules();
    data.document = { ...data.document, sections: data.document.sections.filter((section) => section.key !== 'dates') };
    data.source.tournament = { ...data.source.tournament, venue: null };
    page.readPublicPage.mockResolvedValue({ board: null, rules: data });

    const html = await boardPage();

    expect(html).not.toContain('lucide-map-pin');
    expect(html).not.toContain('lucide-calendar-days');
  });

  it('is the same 404 when neither board nor rules exist', async () => {
    page.readPublicPage.mockResolvedValue({ board: null, rules: null });

    await expect(BoardPage(props())).rejects.toThrow('NEXT_NOT_FOUND');
  });
});

describe('/p/[slug] — 資訊 tab (published)', () => {
  it('offers 競賽規程 between 隊職員名單 and 賽事資訊 when the rules are public', async () => {
    page.readPublicPage.mockResolvedValue({ board: fixtureBoard(), rules: fixtureRules() });

    const html = await boardPage('info');
    const roster = html.indexOf('>隊職員名單</button>');
    const rulesTab = html.indexOf('>競賽規程</button>');
    const event = html.indexOf('>賽事資訊</button>');

    expect(roster).toBeGreaterThan(-1);
    expect(rulesTab).toBeGreaterThan(roster);
    expect(event).toBeGreaterThan(rulesTab);
    expect(html).toContain(`href="/p/${SLUG}/rules"`);
  });

  it('has no 競賽規程 option when the rules are not public or failed to load', async () => {
    page.readPublicPage.mockResolvedValue({ board: fixtureBoard(), rules: null });

    const html = await boardPage('info');

    expect(html).toContain('>隊職員名單</button>');
    expect(html).not.toContain('>競賽規程</button>');
    expect(html).not.toContain('/rules"');
  });
});

describe('/p/[slug]/rules — the printable rules page', () => {
  beforeEach(() => {
    rules.readPublicRules.mockReset();
  });

  it('renders the screen document and measured print sheets with a page-scoped A4 size', async () => {
    rules.readPublicRules.mockResolvedValue({ ...fixtureRules(), published: false });

    const html = renderToStaticMarkup(await RulesPage({ params: Promise.resolve({ slug: SLUG }) }));

    expect(html).toContain('data-rules-document');
    expect(html).toContain('@page { margin: 0; size: 210mm 297mm;');
    expect(html).toContain('data-print-document=""');
    expect(html).not.toMatch(/<footer|counter\(page/);
    expect(html).toContain('class="no-print');
    expect(html).toContain('下載 PDF');
    expect(html).toContain(`href="/p/${SLUG}"`);
    // No organizer-only lines, no draft marker.
    expect(html).not.toContain('草稿');
    expect(html).not.toMatch(/本組 \d+ 隊/);
  });

  it('is a 404 when the rules are not public', async () => {
    rules.readPublicRules.mockResolvedValue(null);

    await expect(RulesPage({ params: Promise.resolve({ slug: SLUG }) })).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
