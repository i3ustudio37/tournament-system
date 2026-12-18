import { Page, PageHeader } from '@/components/layout';
import { Callout } from '@/components/Callout';
import { Icon } from '@/ds';
import styles from '@/app/p/[slug]/board.module.css';
import { PublicBoard } from '@/app/p/[slug]/PublicBoard';
import { PublicRulesMode } from '@/app/p/[slug]/PublicRulesMode';
import type { PublicRules } from '@/lib/public/rules';
import type { PublicBoard as PublicBoardData } from '@/lib/public/read';

export function PublicPreviewView({ id, tournament, query, board, previewRules, consistent, renderedAt }: {
  id: string;
  tournament: { isPublic: boolean; publicSlug: string };
  query: Record<string, string | string[] | undefined>;
  board: PublicBoardData;
  previewRules: PublicRules | null;
  consistent: boolean;
  renderedAt: Date;
}) {
  return (
    <div className={`public-preview ${styles.previewPage}`}>
      <Page className={`no-print ${styles.previewIntro}`}>
        <PageHeader
          title="公開頁預覽"
          actions={(tournament.isPublic || previewRules !== null) && tournament.publicSlug ? (
            <a className={styles.resultLink} href={`/p/${tournament.publicSlug}`} target="_blank" rel="noopener noreferrer">
              <Icon name="external-link" size={16} />開啟公開頁
            </a>
          ) : undefined}
        />
        <div role="status" className={styles.previewNotice}>
          <Icon name="eye" size={18} />
          <strong>主辦者預覽，觀眾唯讀</strong>
          <span>這裡顯示的內容與觀眾看到的公開頁相同，無法在此記分或編輯。</span>
        </div>
      </Page>
      {!tournament.isPublic && previewRules !== null ? (
        <div className={styles.previewFrame}>
          <PublicRulesMode rules={previewRules} pdfHref={`/p/${tournament.publicSlug}/rules`} preview />
        </div>
      ) : consistent ? (
        <div className={styles.previewFrame}>
          <PublicBoard board={board} query={query} basePath={`/t/${id}/public`} now={renderedAt} preview unpublished={!tournament.isPublic}
            rules={tournament.isPublic ? previewRules : null}
            rulesPdfHref={tournament.publicSlug ? `/p/${tournament.publicSlug}/rules` : null} />
        </div>
      ) : (
        <div className={styles.previewStale}>
          <Callout
            tone="warning"
            title="資料版本不一致"
            body="資料剛剛有變更，請重新整理後查看一致的預覽。"
            action={<a href="" className={`no-print ${styles.resultLink}`}><Icon name="refresh-cw" size={16} />重新整理</a>}
          />
        </div>
      )}
    </div>
  );
}
