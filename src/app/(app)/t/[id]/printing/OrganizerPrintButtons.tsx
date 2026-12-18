'use client';

import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { ProductDialog } from '@/components/ProductDialog';
import { Button, Callout, Checkbox } from '@/ds';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import {
  defaultPrintSelection, organizerPrintLabels, organizerPrintTitle, printSelectionState, printStageNames,
  type DivisionPrintKind, type PrintDivision,
} from '@/lib/print/organizer-print';
import { printInFrame } from '@/lib/print/print-frame';
import { useOrganizerFlowContext } from '../OrganizerFlowContext';
import {
  ROUND_ROBIN_BLANK_DIAGRAM_ENABLED, roundRobinPrintDocuments, roundRobinPrintKinds, type RoundRobinPrintDocument,
} from '../bracket/print/print-documents';
import choiceStyles from '../rules/RulesEditor.module.css';
import styles from './OrganizerPrintButtons.module.css';

const printError = '無法準備列印，請再試一次。';
const defaultRoundRobinDocuments: readonly RoundRobinPrintDocument[] = ['crossTable'];
const pageLabels = { schedule: '賽程', bracket: '對戰圖', roster: '隊伍名單' };

function toggleValue<T>(values: readonly T[], value: T, checked: boolean): T[] {
  return checked ? [...values, value] : values.filter(entry => entry !== value);
}

function usePrintJob() {
  const job = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => job.current?.abort(), []);

  async function run(href: string, title: string, onComplete?: () => void) {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setError(null);
    setPending(true);
    try {
      await printInFrame(href, title, controller.signal);
      onComplete?.();
    } catch {
      if (!controller.signal.aborted) setError(printError);
    } finally {
      job.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return { run, pending, error };
}

type TriggerProps = Omit<ComponentProps<typeof Button>, 'onClick' | 'loading' | 'type'>;

export function DivisionPrintButton({
  tournamentId, kind, divisionId, fallbackDivisions = [], preparation = false, ...trigger
}: TriggerProps & {
  tournamentId: string;
  kind: DivisionPrintKind;
  divisionId?: string | null;
  fallbackDivisions?: readonly PrintDivision[];
  preparation?: boolean;
}) {
  const snapshot = useOrganizerFlowContext()?.snapshot;
  const divisions = snapshot?.divisions ?? fallbackDivisions;
  const days = snapshot?.days ?? [];
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" iconLeft="printer" {...trigger} onClick={() => setOpen(true)} />
    {open && <DivisionPrintDialog tournamentId={tournamentId} kind={kind} divisions={divisions}
      days={days} divisionId={divisionId} preparation={preparation} close={() => setOpen(false)} />}
  </>;
}

function DivisionPrintDialog({ tournamentId, kind, divisions, days, divisionId, preparation, close }: {
  tournamentId: string;
  kind: DivisionPrintKind;
  divisions: readonly PrintDivision[];
  days: readonly { date: string }[];
  divisionId?: string | null;
  preparation: boolean;
  close: () => void;
}) {
  const [selection, setSelection] = useState(() => defaultPrintSelection(divisions, divisionId));
  const dialogId = useId();
  const [uncheckedDetails, setUncheckedDetails] = useState<string[]>([]);
  const [roundRobin, setRoundRobin] = useState<Partial<Record<string, readonly RoundRobinPrintDocument[]>>>({});
  const { run, pending, error } = usePrintJob();
  const selected = divisions.filter(({ id }) => selection.includes(id));
  const all = printSelectionState(divisions.length, selected.length);
  const title = `列印${organizerPrintLabels[kind]}`;
  const source = divisions.find(({ id }) => id === divisionId)?.name ?? '全部';
  const detailKind = kind === 'schedule' ? 'day' : kind === 'bracket' ? 'stage' : null;
  const detailLabel = kind === 'schedule' ? '比賽日' : '階段';
  const details = kind === 'schedule' ? days.map(({ date }) => date) : printStageNames(selected);
  const checkedDetails = details.filter(value => !uncheckedDetails.includes(value));
  const documentsFor = (id: string) => roundRobin[id] ?? defaultRoundRobinDocuments;
  const showRoundRobin = (division: PrintDivision) =>
    ROUND_ROBIN_BLANK_DIAGRAM_ENABLED && kind === 'bracket'
    && division.printStages?.some(stage => stage.format === 'round_robin');
  const selectedRoundRobin = selected.filter(showRoundRobin);
  const printable = kind === 'bracket' ? selected.filter(division => division.printStages?.some(stage =>
    checkedDetails.includes(stage.name) && (stage.format !== 'round_robin' ||
      !ROUND_ROBIN_BLANK_DIAGRAM_ENABLED || documentsFor(division.id).length > 0))) : selected;
  const canPrint = printable.length > 0 && (kind === 'roster' || checkedDetails.length > 0);

  function print() {
    const query = new URLSearchParams({ kind });
    for (const division of printable) {
      query.append('division', division.id);
      if (showRoundRobin(division)) {
        for (const document of documentsFor(division.id)) query.append(document, division.id);
      }
    }
    if (detailKind) for (const detail of checkedDetails) query.append(detailKind, detail);
    void run(`/t/${tournamentId}/print?${query}`, organizerPrintTitle(kind, printable), close);
  }

  return <ProductDialog open pending={pending} onClose={close} width={560} placement="sheet" surfaceInset="well"
    compactControls title={title} subtitle={preparation ? '賽前準備' : `${pageLabels[kind]} · ${source}`} error={error}
    footer={<>
      <Button type="button" variant="ghost" disabled={pending} onClick={close}>取消</Button>
      <Button type="button" variant="primary" iconLeft="printer" loading={pending}
        disabled={pending || !canPrint} onClick={print}>{pending ? '準備列印中…' : '列印'}</Button>
    </>}>
    <fieldset className={choiceStyles.choiceList} aria-label="選擇組別" disabled={pending}>
      <div className={styles.selectionHeader}>
        <label className={styles.selectAll}>
          <Checkbox native tone="ink" {...all} disabled={divisions.length === 0}
            onChange={event => setSelection(event.currentTarget.checked ? defaultPrintSelection(divisions) : [])} />
          全選
        </label>
        <span className={styles.count} role="status">已選 {selected.length}／{divisions.length} 組</span>
      </div>
      {selectedRoundRobin.length > 1 && <div className={styles.roundRobinAll}
        role="group" aria-label="所有循環賽組別">
        <span className={choiceStyles.choiceTitle}>所有循環賽組別</span>
        <div className={styles.detailChoices}>
          {roundRobinPrintKinds.map(document => {
            const checked = selectedRoundRobin.filter(division => documentsFor(division.id).includes(document)).length;
            return <label key={document} className={styles.detailChoice}>
              <Checkbox native tone="ink" {...printSelectionState(selectedRoundRobin.length, checked)}
                onChange={event => {
                  const on = event.currentTarget.checked;
                  setRoundRobin(previous => {
                    const next = { ...previous };
                    for (const { id } of selectedRoundRobin) {
                      const documents = previous[id] ?? defaultRoundRobinDocuments;
                      next[id] = documents.includes(document) === on ? documents : toggleValue(documents, document, on);
                    }
                    return next;
                  });
                }} />
              {roundRobinPrintDocuments[document]}
            </label>;
          })}
        </div>
      </div>}
      {divisions.map(division => {
        const on = selection.includes(division.id);
        const showDocuments = on && showRoundRobin(division);
        const documents = documentsFor(division.id);
        const formatId = kind === 'bracket' && division.stageSummary ? `${dialogId}-format-${division.id}` : undefined;
        const skippedId = showDocuments && documents.length === 0 ? `${dialogId}-skipped-${division.id}` : undefined;
        const onlyRoundRobin = division.printStages?.every(stage => stage.format === 'round_robin');
        return <div key={division.id} className={`${choiceStyles.choice} ${styles.divisionRow}`} data-disabled={pending}
          data-selected={on || undefined}>
          <label className={styles.divisionChoice}>
            <Checkbox native tone="ink" checked={on} aria-label={division.name}
              aria-describedby={[formatId, skippedId].filter(Boolean).join(' ') || undefined} onChange={event => {
              const checked = event.currentTarget.checked;
              setSelection(previous => toggleValue(previous, division.id, checked));
            }} />
            <span className={choiceStyles.choiceText}>
              <span className={choiceStyles.choiceTitle}>{division.name}</span>
              {formatId && <span id={formatId} className={choiceStyles.choiceMeta}>{division.stageSummary}</span>}
              {skippedId && <span id={skippedId} className={choiceStyles.choiceMeta}>
                {onlyRoundRobin ? '都沒勾，這組不印' : '都沒勾，循環賽不印'}
              </span>}
            </span>
          </label>
          {showDocuments && <div className={styles.detailChoices} role="group" aria-label={`${division.name}循環賽印法`}>
            {roundRobinPrintKinds.map(document => <label key={document} className={styles.detailChoice}>
              <Checkbox native tone="ink" checked={documents.includes(document)} onChange={event => {
                const checked = event.currentTarget.checked;
                setRoundRobin(previous => ({ ...previous,
                  [division.id]: toggleValue(previous[division.id] ?? defaultRoundRobinDocuments, document, checked),
                }));
              }} />
              {roundRobinPrintDocuments[document]}
            </label>)}
          </div>}
        </div>;
      })}
    </fieldset>
    {detailKind && <fieldset className={styles.details} disabled={pending}>
      <legend className={choiceStyles.choiceTitle}>{detailLabel}</legend>
      <div className={styles.detailChoices}>
        {details.map(value => <label key={value} className={styles.detailChoice}>
          <Checkbox native tone="ink" checked={!uncheckedDetails.includes(value)} onChange={event => {
            const unchecked = !event.currentTarget.checked;
            setUncheckedDetails(previous => toggleValue(previous, value, unchecked));
          }} />
          {detailKind === 'day' ? shortDateWithWeekday(value) : value}
        </label>)}
      </div>
    </fieldset>}
  </ProductDialog>;
}

export function PosterPrintButton({ tournamentId, className, style }: Pick<TriggerProps, 'className' | 'style'> & {
  tournamentId: string;
}) {
  const { run, pending, error } = usePrintJob();
  function print() {
    void run(`/t/${tournamentId}/print?kind=poster`, organizerPrintTitle('poster'));
  }
  return <>
    <Button type="button" variant="secondary" block iconLeft="printer" className={className} style={style}
      loading={pending} disabled={pending} onClick={print}>{pending ? '準備列印中…' : '列印 QR 海報'}</Button>
    {error && <Callout className={styles.posterError} role="alert" tone="danger" body={error} />}
  </>;
}
