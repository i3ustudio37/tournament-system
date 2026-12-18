// Frozen legacy markup. New print formats use the design-system PrintPage.
import type { ReactNode } from 'react';
import { stageFormatLabel } from '@/lib/stages/labels';
import type { StageSection } from '../model';
import type { PrintSheetProps } from './types';
import styles from './legacy-bracket-print.module.css';

export function LegacyBracketSheets({ children }: { children: ReactNode }) {
  return <div className={styles.bracketPrint}>
    <div className="print-only print-bracket-sheets">{children}</div>
  </div>;
}

export function Sheet({
  className,
  tournamentName,
  divisionName,
  eventMeta,
  section,
  detail,
  body,
}: {
  className: string;
  tournamentName: string;
  divisionName: string;
  eventMeta: string;
  section: StageSection;
  detail: string;
  body: ReactNode;
}) {
  return (
    <article className={`print-sheet ${className}`}>
      <header className="print-sheet-header">
        <div>
          <p className="print-sheet-eyebrow">{divisionName} · 階段 {section.stage.stageOrder}</p>
          <h1>{tournamentName}</h1>
          <p className="print-sheet-title">{section.stage.name} · {detail}</p>
        </div>
        <p className="print-sheet-event-meta">{eventMeta}</p>
      </header>
      <main className="print-sheet-content">{body}</main>
    </article>
  );
}
export function PendingSheet({ section, tournamentName, divisionName, eventMeta }: PrintSheetProps<'empty'>) {
  return (
    <Sheet
      key={section.stage.id}
      className="print-sheet--portrait"
      tournamentName={tournamentName}
      divisionName={divisionName}
      eventMeta={eventMeta}
      section={section}
      detail={stageFormatLabel(section.stage.format, section.stage.config.groupCount)}
      body={<p className="print-pending">這個階段尚未產生賽程。</p>}
    />
  );
}
