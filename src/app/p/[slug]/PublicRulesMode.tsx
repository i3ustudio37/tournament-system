import { AppIdentity, BrandFooter } from '@/components/AppIdentity';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Page } from '@/components/layout';
import { Icon } from '@/ds';
import type { PublicRules as PublicRulesData } from '@/lib/public/rules';
import { rulesModeDateLabel } from '@/lib/public/rules-view';

import styles from './board.module.css';
import { PublicRules } from './PublicRules';
import { IntroNavigationLink } from './intro/IntroNavigationLink';
import rulesStyles from './PublicRules.module.css';

/**
 * 規程模式（#14 §7.1）：賽事未發布、規程已公開。只畫 `get_public_rules_v1` 給的東西。
 *
 * 刻意不渲染任何分頁、名單、賽程、排名、「我的隊伍」、App 入口提示，也沒有任何會
 * 輪詢或讀 board 資料的 client 元件（`LiveStatus`、`TeamFinder`、`MyTeamHighlight`…）：
 * 這一頁唯一的 client 程式是主題切換與「全部展開」，都不發請求。
 */
export function PublicRulesMode({
  rules,
  pdfHref,
  preview = false,
  introPath = null,
}: {
  rules: PublicRulesData;
  pdfHref: string;
  preview?: boolean;
  introPath?: string | null;
}) {
  const dateLabel = rulesModeDateLabel(rules);
  const venue = rules.source.tournament.venue;

  return (
    // No bottom tab bar in this mode, so `rulesStyles.mode` reserves no room for one.
    <Page className={`public-board ${styles.board} ${rulesStyles.mode}`} data-public-rules-mode>
      <header className={styles.header}>
        <div className={styles.brand}>
          <AppIdentity compact />
          <div className={`no-print ${styles.headerActions}`}>
            <ThemeToggle />
          </div>
        </div>
        <div className={styles.eventCopy}>
          <h1>{rules.name}</h1>
          {(dateLabel !== null || venue !== null) && (
            <div className={`tnum ${styles.meta}`}>
              {dateLabel !== null && <span><Icon name="calendar-days" size={14} />{dateLabel}</span>}
              {venue !== null && <span><Icon name="map-pin" size={14} />{venue}</span>}
            </div>
          )}
          <p className={rulesStyles.notice} role="note">
            {preview ? '主辦者預覽：賽程與名單尚未公布，觀眾目前只看得到競賽規程。' : '賽程與名單尚未公布'}
          </p>
        </div>
      </header>
      {introPath && <IntroNavigationLink href={introPath}>賽事介紹</IntroNavigationLink>}
      <PublicRules rules={rules} pdfHref={pdfHref} />
      <footer className={styles.footer}>公開競賽規程 · 唯讀。</footer>
      <BrandFooter />
    </Page>
  );
}
