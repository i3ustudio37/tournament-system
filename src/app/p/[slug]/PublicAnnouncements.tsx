import type { ReactNode } from 'react';
import type { PublicAnnouncementV1 } from '@/lib/public/contract/v1';
import { announcementPublishedAtLabel } from '@/lib/public/announcements';
import styles from './board.module.css';

/** `actions` is only passed by the organiser's publish page; public pages render without it. */
export function PublicAnnouncements({ announcements, latestOnly = false, actions }: {
  announcements?: PublicAnnouncementV1[];
  latestOnly?: boolean;
  actions?: (announcement: PublicAnnouncementV1) => ReactNode;
}) {
  if (!announcements?.length) return null;
  const visible = latestOnly ? announcements.slice(0, 1) : announcements;
  return <section className={styles.announcements} aria-label="賽事公告">
    <h2>賽事公告</h2>
    {visible.map((announcement) => <article key={announcement.id}>
      <time dateTime={announcement.createdAt}>{announcementPublishedAtLabel(announcement.createdAt)}</time>
      <p className={styles.announcementBody}>{announcement.body}</p>
      {actions?.(announcement)}
    </article>)}
    <p className={styles.announcementAttribution}>公告由主辦方發布</p>
  </section>;
}
