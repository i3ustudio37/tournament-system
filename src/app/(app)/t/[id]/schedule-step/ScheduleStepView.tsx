import Link from 'next/link';
import type { ReactNode } from 'react';
import { FlowActionBar, FlowNextLink } from '@/components/FlowActionBar';
import { Badge, Button, Icon } from '@/ds';
import {
  COURT_SHARING_ID, FIRST_GENERATED_HINT, FIT_HELP, schedulePanelModel, scheduleStageLines, type ScheduleButton,
} from '@/lib/stages/generate-panel-model';
import { overflowText, pointText, scheduleHours, type ScheduleDivision, type ScheduleOverview } from '@/lib/stages/schedule-overview';
import { ScheduleTimeline } from './ScheduleTimeline';
import { ScheduleViewTabs } from './ScheduleViewTabs';
import { ScheduleOrder } from './ScheduleOrder';
import styles from '../GeneratePanel.module.css';

type ScheduleModel = ReturnType<typeof schedulePanelModel>;

function byeNote(count = 0) {
  return count > 0 ? `（含輪空 ${count} 場）` : '';
}

export function ScheduleStepView({
  tournamentId, overview, model, policy, feedback, reorderNotice, reorderDisabled, busy,
  onHelp, onMove, renderButton, renderRowButton, mapHref, showAllTabs = false,
}: {
  tournamentId: string; overview: ScheduleOverview; model: ScheduleModel;
  policy?: ReactNode; feedback?: ReactNode; reorderNotice?: ReactNode; reorderDisabled: boolean; busy?: boolean;
  onHelp: (division: ScheduleDivision) => void;
  onMove: (index: number, direction: 'up' | 'down') => void;
  renderButton: (entry: ScheduleButton, small?: boolean) => ReactNode;
  renderRowButton: (entry: ScheduleButton) => ReactNode;
  mapHref?: (href: string) => string;
  showAllTabs?: boolean;
}) {
  const { days, divisions } = overview;
  const { selected, isGenerated, failed, allFit, latest, regenerate, primary, next } = model;
  const countScope = selected ?? overview;
  const base = `/t/${tournamentId}`;
  const over = failed[0];
  const singleOver = selected?.fit === 'unplaced' ? selected : null;
  const describedFailure = selected ? singleOver : over;
  const state = describedFailure ? '排不進' : selected ? isGenerated ? '已產生' : '尚未產生' : allFit ? '排得進' : '未完成';
  const [footerLead, footerNames] = model.footer.split(' · 會產生 ');
  const footer = model.footer === FIRST_GENERATED_HINT
    ? <span className={styles.footerHint}><Icon name="info" size={14} />{model.footer}</span>
    : footerNames ? <span>{footerLead} · 會產生 <strong>{footerNames}</strong></span> : model.footer;

  return <section id="generation-checklist" className={styles.panel} aria-label="賽程" aria-busy={busy}>
    <header className={styles.pageHeading}>
      <h2>{selected?.name ?? '全部組別'}</h2>
      <span className={styles.pageCount}>{countScope.matchCount} 場{byeNote(countScope.byeCount)}</span>
      {(selected || showAllTabs) && <ScheduleViewTabs tournamentId={tournamentId} selected={selected ?? null}
        view="summary" mapHref={mapHref} />}
      <span className={styles.spacer} />
      {selected ? <Badge tone={isGenerated ? 'success' : singleOver ? 'danger' : 'neutral'} size="md">
        {isGenerated ? <><Icon name="check" size={14} />完成</> : `未完成 · ${singleOver ? '排不進' : '尚未產生'}`}
      </Badge> : <>
        {over && <Badge tone="neutral" size="md">未完成 · <span className={styles.overStatus}>{over.name} 排不進</span></Badge>}
        {regenerate && renderButton(regenerate, true)}
      </>}
    </header>
    {feedback}
    <section className={styles.card}>
      <header className={selected ? `${styles.cardHeading} ${styles.summaryHeading}` : styles.cardHeading}>
        <h3>{selected ? '賽程摘要' : '整場檢查'}</h3>
        {!selected && <div className={styles.eventHours}>
          <span>{scheduleHours(days, overview.courtCount)}</span>
          <Link href={`${base}?step=resources`}>修改</Link>
        </div>}
        {selected && <Badge tone={isGenerated ? 'success' : singleOver ? 'danger' : 'neutral'} size="md">
          {isGenerated && <Icon name="check" size={14} />}{state}
        </Badge>}
      </header>
      <div className={styles.summaryBody}>
        {(!selected || singleOver) && <div className={styles.fitResult} data-over={Boolean(describedFailure)}>
          <strong><span><Icon name={describedFailure ? 'triangle-alert' : allFit ? 'check' : 'circle-dashed'} size={16} /></span>{state}</strong>
          {describedFailure ? <>
            <span>{overflowText(describedFailure)}</span>
            <Button type="button" variant="ghost" size="sm" style={{ border: 0 }} onClick={() => onHelp(describedFailure)}>{FIT_HELP}</Button>
          </> : allFit && latest && <span>{latest}</span>}
        </div>}
        <ScheduleTimeline days={days} divisions={selected ? [selected] : divisions} all={!selected} onHelp={onHelp} />
      </div>
      {selected && selected.stages.length > 0 && <div className={styles.stageCards}>
        {scheduleStageLines(selected, days).map(stage => <div key={stage.id} className={styles.stageCard}>
          <div><small>階段 {stage.order}</small><h3>{stage.label}</h3></div>
          <strong className={styles.stageCount}>{stage.matchCount}</strong><span>場</span>
          <span>{[byeNote(stage.byeCount), stage.range].filter(Boolean).join(' ')}</span><span>{stage.courtText}</span>
        </div>)}
      </div>}
    </section>

    {selected ? isGenerated && selected.rounds.length > 0 && <section className={styles.card}>
        <header className={styles.cardHeading}><h3>各輪開打時間</h3></header>
        <table className={styles.roundTable} aria-label="各輪開打時間">
          <tbody>{selected.rounds.map(round => <tr key={`${round.stageId}:${round.key ?? round.round}:${round.dayIndex}`}>
            <th scope="row">{round.label}</th><td>{pointText(round, days)}</td>
          </tr>)}</tbody>
        </table>
      </section> : <div className={styles.policyOrder}>
      {policy && <section id={COURT_SHARING_ID} className={styles.card}>{policy}</section>}
      <ScheduleOrder divisions={divisions} statuses={model.rowStatuses} buttons={model.rowButtons} onHelp={onHelp}
        onMove={onMove} reorderDisabled={reorderDisabled} renderButton={renderRowButton} notice={reorderNotice} />
    </div>}

    <FlowActionBar label="產生賽程操作" status={footer} tone={isGenerated || (regenerate !== null && primary?.disabled)
      ? 'saved' : 'pending'} actions={<>
      {selected && regenerate && renderButton(regenerate)}
      {next?.incompleteHint && <Link className={styles.incompleteLink} href={next.incompleteHint.href}>
        <Icon name="triangle-alert" size={16} />{next.incompleteHint.label}
      </Link>}
      {next && <FlowNextLink href={next.href} label={next.label} truncateLabel />}
      {primary && renderButton(primary)}
    </>} />
  </section>;
}
