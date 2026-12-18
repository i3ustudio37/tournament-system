import styles from './PrintTable.module.css';

export function PrintTable({ heading, header, children, className, ...rest }) {
  return (
    <div className={styles.block}>
      {heading && <h3 className={styles.heading}>{heading}</h3>}
      <div className={styles.frame}>
        <table {...rest} className={[styles.table, className].filter(Boolean).join(' ')}>
          {header && <thead>{header}</thead>}
          {children}
        </table>
      </div>
    </div>
  );
}
