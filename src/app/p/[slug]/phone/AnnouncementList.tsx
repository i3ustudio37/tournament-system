import {
  ANNOUNCEMENT_ATTRIBUTION,
  announcementReportUrl,
  type AnnouncementItem,
} from '@participant/push/announcements';
import { contactEmail } from '@/lib/public/contact';
import styles from './phone.module.css';

/** 公告清單（新的在上）與「公告由主辦方發布／回報」；設定頁與未讀列表共用，同 App `AnnouncementList`。 */
export function AnnouncementList({
  code,
  items,
  withReport = true,
}: {
  code: string;
  items: readonly AnnouncementItem[];
  withReport?: boolean;
}) {
  return (
    <div className={styles.announcementWrap}>
      <ul className={styles.announcementGroup}>
        {items.map((item) => (
          <li key={item.id} className={styles.announcementItem}>
            <time dateTime={item.createdAt} className={styles.note}>{item.timeLabel.slice(5)}</time>
            <p className={styles.announcementBody}>{item.body}</p>
          </li>
        ))}
      </ul>
      {withReport && (
        <div className={styles.attribution}>
          <span className={styles.note}>{ANNOUNCEMENT_ATTRIBUTION}</span>
          {contactEmail && <a className={styles.report} href={announcementReportUrl(code, items, contactEmail)}>回報</a>}
        </div>
      )}
    </div>
  );
}
