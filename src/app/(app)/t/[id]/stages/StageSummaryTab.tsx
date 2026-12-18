'use client';

import { Fragment } from 'react';
import { Button } from '@/ds';
import { buildTournamentSummary, summaryForWeb, type StageSummary, type SummaryItem } from '@/lib/stages/summary';
import type { StagePlanItem } from '@/lib/stages/stage-plan';
import type { StageRecord } from '@/lib/stages/types';
import styles from './StagePlanEditor.module.css';
import { SummaryPrint } from '../summary/SummaryPrint';
import { summaryStageItems } from '../summary/summary-print-items';

interface StageSummaryTabProps {
  divisionId: string;
  divisionName: string;
  tournamentName?: string;
  rosterCount?: number;
  stages: readonly StagePlanItem[];
}

function buildDisplayItems(stage: StageSummary, records: readonly StageRecord[], index: number): SummaryItem[] {
  return summaryStageItems(stage, records[index], records[index - 1], records[index + 1])
    .filter(({ label }) => label !== '時間' && label !== '場地' && label !== '冠軍賽');
}

export function StageSummaryTab({ divisionId, divisionName, tournamentName = divisionName, rosterCount = 0, stages }: StageSummaryTabProps) {
  const stageRecords: StageRecord[] = stages.map((stage, index) => ({
    id: stage.existingStageId ?? stage.clientKey,
    divisionId,
    stageOrder: index + 1,
    name: stage.name || `階段 ${index + 1}`,
    format: stage.config.format,
    config: stage.config,
    status: 'draft',
  }));

  const summary = summaryForWeb(buildTournamentSummary(stageRecords));

  return (
    <section className={styles.card} aria-label={`${divisionName}賽制摘要`}>
      <div className={styles.ch}>
        <h3>{divisionName}怎麼打</h3>
        <span className={styles.sp} />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          iconLeft="printer"
          className={styles.printBtn}
          onClick={() => window.print()}
        >
          列印
        </Button>
      </div>

      {summary.stages.length === 0 ? (
        <div className={styles.cb}>
          <p className={styles.emptySummaryText}>尚無階段。切回「設定」新增階段後，這裡會顯示完整規則摘要。</p>
        </div>
      ) : (
        <>
          <div className={`${styles.cb} ${styles.summaryBody}`}>
            {summary.stages.map((stage, index) => {
              const items = buildDisplayItems(stage, stageRecords, index);
              const timeItem = stage.items.find((item) => item.label === '時間');
              const courtItem = stage.items.find((item) => item.label === '場地');
              return (
                <div key={stage.id} className={styles.sst}>
                  <div className={styles.sl3}>
                    <small>階段 {stage.stageOrder}</small>
                    <b>{stage.name}</b>
                    <span>{stage.displayFormatLabel}</span>
                  </div>
                  <div className={styles.summaryMid}>
                    <p>{stage.formatLine}</p>
                    <dl>
                      {items.map((item) => (
                        <Fragment key={`${item.label}-${item.value}`}>
                          <dt>{item.label}</dt>
                          <dd>{item.value}</dd>
                        </Fragment>
                      ))}
                      {stage.grandFinal && (
                        <>
                          <dt>冠軍賽</dt>
                          <dd>{stage.grandFinal.label}</dd>
                        </>
                      )}
                    </dl>
                  </div>
                  <div className={styles.stm}>
                    <b>時間</b>
                    {timeItem && <p>{timeItem.value}</p>}
                    {courtItem && <p>{courtItem.value}</p>}
                    {stage.estimateNote && <p>{stage.estimateNote}</p>}
                  </div>
                </div>
              );
            })}
          </div>
          <div className={`${styles.cb} ${styles.summaryFooter}`}>
            <b className={styles.rkTitle}>排名與同分</b>
            <p className={styles.rk}>
              {summary.tiebreakers.join(' → ')}
              {summary.tiebreakNote ? `（${summary.tiebreakNote}）` : ''}
            </p>
          </div>
        </>
      )}
      <SummaryPrint eventName={tournamentName} divisions={[{
        id: divisionId, title: divisionName, records: stageRecords, teamCount: rosterCount,
      }]} />
    </section>
  );
}
