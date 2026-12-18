import styles from './PrintPage.module.css';

export function PrintPage({ eventName, documentName, detail, range, repeatEventName, children, className, ...rest }) {
  return (
    <section {...rest} className={[styles.page, className].filter(Boolean).join(' ')} data-print-page=""
      data-print-repeat-event={repeatEventName || undefined}>
      <header className={styles.header}>
        <h1 className={styles.eventName}>{eventName}</h1>
        <div className={styles.heading}>
          <h2 className={styles.documentName}>{documentName}</h2>
          <span className={styles.detail}>
            {detail}
            {range && <span data-print-range="" hidden>{detail ? ' · ' : ''}{range}</span>}
          </span>
        </div>
      </header>
      <div className={styles.content}>{children}</div>
    </section>
  );
}
