import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PrintRulesSheets } from '@/app/(app)/t/[id]/rules/print/PrintRulesSheets';
import { formatRulesUpdatedAt, RulesDocument } from '@/components/rules/RulesDocument';
import { redirectToLowercaseSlug } from '@/lib/public/slug-case';
import { readPublicRules } from '@/lib/public/rules';

import styles from './rules.module.css';
import { PublicRulesPrintToolbar } from './PublicRulesPrintToolbar';

/** The organizer can change or unpublish the rules at any time; nothing to cache. */
export const dynamic = 'force-dynamic';

/**
 * Title = tournament name only (never rules text); noindex like every public
 * page (#14 §5.6). Unknown, unpublished-rules and malformed slugs share the
 * generic title, so the tab does not confirm anything.
 */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  redirectToLowercaseSlug(slug, '/rules');
  const rules = await readPublicRules(slug).catch(() => null);

  return {
    title: rules === null ? '競賽規程 · 賽事資訊' : `${rules.name} · 競賽規程`,
    description: rules === null ? undefined : `${rules.name} 競賽規程`,
    robots: { index: false, follow: false },
  };
}

/**
 * 公開的競賽規程專頁（#14 §6、§7.1），也是「下載 PDF」的目標：A4 列印版面。
 *
 * 只讀 `get_public_rules_v1`（發布前後都一樣），不讀 board；規程未公開、查無、
 * 格式錯同一個 404。內容與主辦方列印版相同，但沒有主辦方專用的行。
 */
export default async function PublicRulesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  redirectToLowercaseSlug(slug, '/rules');
  const rules = await readPublicRules(slug);

  if (rules === null) notFound();
  const updated = formatRulesUpdatedAt(rules.rendered.updatedAt);

  return (
    <div className={styles.page} data-public-rules-print-page>
      <PublicRulesPrintToolbar boardHref={`/p/${slug}`} />
      <div className={`no-print ${styles.sheet}`}>
        <RulesDocument rules={rules.rendered} />
      </div>
      <PrintRulesSheets rules={rules.rendered} detail={updated === null ? undefined : `最後更新：${updated}`} />
    </div>
  );
}
