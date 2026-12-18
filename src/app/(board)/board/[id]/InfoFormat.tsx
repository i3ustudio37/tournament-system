'use client';

import { useState } from 'react';
import type { PublicStageSummaryV1 } from '@contract/v1';
import { stageInfo } from '@participant/ui/stageInfo';
import type { RulesView } from '@participant/model/rules';
import { ListItem } from '@/ds';
import type { BoardFormatView } from '@/lib/board/format-model';
import { RulesSection } from '@/app/p/[slug]/phone/info/RulesSection';
import { BoardActionDialog } from './BoardActionDialog';
import styles from './info.module.css';

type Details = { stage: PublicStageSummaryV1 } | { rules: RulesView };

export function InfoFormat({ format, division }: { format: BoardFormatView; division: string }) {
  const { snapshot, eligibility, forfeitScores, byeScores } = format;
  const divisions = snapshot.schedule.divisions.filter(({ id }) => !division || id === division);
  const [details, setDetails] = useState<Details | null>(null);
  const detailStage = details && 'stage' in details ? details.stage : null;
  const detailTime = detailStage?.items.find(({ label }) => label === '時間');

  return <div className={styles.formatPage}>
    {divisions.map(({ id, name }) => {
      const stages = snapshot.summary.filter((summary) => summary.divisionId === id || summary.divisionId === null && divisions.length === 1)
        .flatMap((summary) => summary.stages).sort((a, b) => a.stageOrder - b.stageOrder);
      const rules = eligibility[id];
      const teamCount = snapshot.teams.filter((team) => team.divisionId === id).length;
      const firstStageGroups = new Set(snapshot.matches.filter((match) => match.stageId === stages[0]?.stageId && match.groupNo !== null).map((match) => match.groupNo)).size;

      return <section key={id} className={styles.formatGroup} aria-label={name}>
        <header className={styles.formatHeading}><h2>{name}</h2><span>{teamCount} 隊{firstStageGroups > 1 && ` · ${firstStageGroups} 組`}</span></header>
        {rules && <button type="button" className={styles.rulesSummary} onClick={() => setDetails({ rules })}>
          <strong>競賽規程</strong>{rules.updated && <span>最後更新：{rules.updated}</span>}<span className={styles.formatMore}>更多 ›</span>
        </button>}
        {stages.map((stage) => {
          const { metrics, facts } = stageInfo(stage, snapshot);
          const forfeit = forfeitScores[stage.stageId];
          const bye = byeScores[stage.stageId];
          const kind = snapshot.stages.find(({ id }) => id === stage.stageId)?.format;
          const scope = kind === 'single_elim' || kind === 'double_elim'
            ? snapshot.results.finalPlacements.find(({ stageId }) => stageId === stage.stageId)?.scope
            : undefined;
          return <article key={stage.stageId} className={styles.formatStage} data-info-stage={stage.stageId}>
            <header>
              <h3>{stage.stageOrder}. {stage.name}</h3>
              <span className={styles.formatBadge}>{stage.formatLabel}</span>
              <button type="button" className={styles.formatMore} aria-label={`${stage.stageOrder}. ${stage.name}，${stage.formatLabel}，更多`} onClick={() => setDetails({ stage })}>更多 ›</button>
            </header>
            <div className={styles.formatMetrics}>{metrics.map(({ label, value }) => <div key={label} data-stage-metric><span>{label}</span><strong>{value}</strong></div>)}</div>
            <dl className={styles.formatFacts}>
              {facts.map(({ label, value }) => <div key={label} data-stage-fact><dt>{label}</dt><dd>{value}</dd></div>)}
              {forfeit && <ListItem title={forfeit.label} customLayout data-stage-fact><dt>{forfeit.label}</dt><dd>{forfeit.value}</dd></ListItem>}
              {bye && <ListItem title={bye.label} customLayout data-stage-fact><dt>{bye.label}</dt><dd>{bye.value}</dd></ListItem>}
              {scope != null && <div data-stage-fact><dt>名次</dt><dd>取 {scope} 名</dd></div>}
              {(kind === 'round_robin' || kind === 'swiss') && !!stage.tiebreakers?.length && <div><dt>比序</dt><dd><ol>{stage.tiebreakers.map((text, index) => <li key={index}>{text}</li>)}</ol></dd></div>}
            </dl>
          </article>;
        })}
      </section>;
    })}
    {details && <BoardActionDialog open compactClose footerCompact closeLabel="關閉" onClose={() => setDetails(null)} title={detailStage ? (
      <span className={styles.formatDetailTitle}>
        {detailStage.stageOrder}. {detailStage.name}
        <span className={styles.formatBadge}>{detailStage.formatLabel}</span>
      </span>
    ) : '競賽規程'} width={560}>
      {detailStage && <>
        <dl className={styles.formatFacts}>
          {detailTime && <div data-stage-detail><dt>{detailTime.label}</dt><dd>{detailTime.value}</dd></div>}
          {stageInfo(detailStage, snapshot).details.map(({ label, value }) => <div key={label} data-stage-detail><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        {detailStage.estimateNote && <p>{detailStage.estimateNote}</p>}
        {detailStage.tiebreakNote && <p>{detailStage.tiebreakNote}</p>}
      </>}
      {'rules' in details && <RulesSection rules={details.rules} printHref={null} />}
    </BoardActionDialog>}
  </div>;
}
