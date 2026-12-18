import Link from 'next/link';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Icon, Popover } from '@/ds';
import type { GenerateConfirm } from '@/lib/stages/generate-panel-model';
import type { ScheduleDivision } from '@/lib/stages/schedule-overview';
import styles from '../GeneratePanel.module.css';

const adviceIcons: Record<string, string> = {
  add_courts: 'plus', add_day: 'calendar-days', extend_end: 'arrow-left-right', 'court-sharing': 'refresh-cw',
};

export function ScheduleRegenerateDialog({ spec, close, confirm }: {
  spec: GenerateConfirm | null; close: () => void; confirm: () => void;
}) {
  return <ConfirmDialog variant="sheet" open={spec !== null} level={spec?.level ?? 1} title={spec?.title ?? ''}
    body={spec?.body || undefined} impacts={spec?.impacts} checkLabel={spec?.checkLabel}
    confirmLabel={spec?.confirmLabel ?? ''} confirmIcon="refresh-cw" onClose={close} onConfirm={confirm} />;
}

export function ScheduleFitDialog({ division, details, reasons, advice, pending, error, close }: {
  division: ScheduleDivision | null;
  details: string[][];
  reasons: string[];
  advice: readonly { title: string; why: string | null; label: string; href: string; kind?: string }[];
  pending: boolean;
  error: string | null;
  close: () => void;
}) {
  return <Popover width={440} className={styles.fitPopover} open={division !== null} onClose={close}
    title={division ? `${division.name} 排不進` : ''}>
    {division && <div className={styles.fitDialog} aria-busy={pending}>
      {(details.length > 0 || reasons.length > 0) && <dl className={styles.overflowDetails}>
        {details.map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}
        {reasons.length > 0 && <div><dt>原因</dt><dd>{reasons.map(reason => <div key={reason}>{reason}</div>)}</dd></div>}
      </dl>}
      {pending && <p role="status">分析中…</p>}
      {error && <p role="alert">{error}</p>}
      {advice.length > 0 && <div className={styles.fitAdvice}><strong>可以這樣調整</strong>
        {advice.map(item => <Link key={item.title} href={item.href} title={item.why ?? undefined} onClick={close}>
          <span><Icon name={adviceIcons[item.kind ?? ''] ?? 'pencil'} size={16} />{item.title}</span><span>{item.label}</span>
        </Link>)}
      </div>}
    </div>}
  </Popover>;
}
