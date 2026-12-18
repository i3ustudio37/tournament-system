import React from 'react';
import { Icon } from '@/ds';
import { EmptyState } from './EmptyState';
import { Callout } from './Callout';
import { byeScoreItem, forfeitScoreItem, type StageSummary, type SummaryItem, type TournamentSummary } from '@/lib/stages/summary';
import type { StageRecord } from '@/lib/stages/types';
import styles from './FormatSummary.module.css';

/** Additional labels read existing config only; the rules engine is unchanged. */
function displayItems(stage: StageSummary, records: readonly StageRecord[]): SummaryItem[] {
  const config = records.find((record) => record.id === stage.id)?.config;
  const forfeit = forfeitScoreItem(config);
  const bye = byeScoreItem(config);
  const pairingLabels = { 'crossover-v1': '固定交叉配對', 'draw-v1': '隨機抽籤配對', 'avoid-v1': '避免同組（舊規則）' };
  const byeLabels = { draw: '抽籤決定輪空', 'fill-best-next': '以最佳下一名補足' };
  return [...stage.items,
    ...(forfeit ? [forfeit] : []),
    ...(bye ? [bye] : []),
    ...(config?.groupMethod ? [{ label: '分組方式', value: config.groupMethod === 'seed' ? '依種子蛇形' : '隨機' }] : []),
    ...(config?.sameUnit ? [{ label: '同單位', value: config.sameUnit === 'separate' ? '盡量分到不同組' : '可同組' }] : []),
    ...(config?.placementScope ? [{ label: '名次範圍', value: `前 ${config.placementScope} 名` }] : []),
    ...(config?.tieMode ? [{ label: '同輪名次', value: config.tieMode === 'playoff' ? '加賽' : '並列' }] : []),
    ...(config?.pairingRule ? [{ label: '晉級配對', value: pairingLabels[config.pairingRule] }] : []),
    ...(config?.byeRule ? [{ label: '輪空處理', value: byeLabels[config.byeRule] }] : []),
  ];
}

function RuleItems({ items }: { items: readonly SummaryItem[] }) {
  return <dl className={styles.details}>{items.map((item) => <React.Fragment key={item.label}>
    <dt>{item.label}</dt><dd>{item.value}</dd>
  </React.Fragment>)}</dl>;
}

export interface FormatSummaryProps {
  summary: TournamentSummary;
  emptyMessage?: string;
  /** Optional already-loaded records supply additional stage settings. */
  stageRecords?: readonly StageRecord[];
}

export function FormatSummary({ summary, emptyMessage, stageRecords = [] }: FormatSummaryProps) {
  if (summary.stages.length === 0) return <EmptyState icon="file-text" title="還沒有階段" body={emptyMessage ?? '各組別設定階段規劃後，這裡會列出階段與規則摘要。'} />;
  return <div className={styles.list}>
    <ol className={styles.stages}>{summary.stages.map((stage, index) => {
      const items = displayItems(stage, stageRecords);
      return <li key={stage.id} className={`summary-block ${styles.stage}`}>
        <span className={styles.eyebrow}>階段 {index + 1}</span>
        <div className={styles.stageHeading}><h3 className={styles.title}>{stage.name}</h3><span className={styles.format}>{stage.displayFormatLabel}</span></div>
        <div className={styles.rules}>
          <p className={styles.explanation}>{stage.formatLine}</p>
          <RuleItems items={items.filter((item) => item.label !== '時間' && item.label !== '場地')} />
          {stage.grandFinal && <dl className={styles.details}><dt>冠軍賽</dt><dd>{stage.grandFinal.label}<span className={styles.hint}>{stage.grandFinal.hint}</span></dd></dl>}
          {stage.tiebreakers && (stage.tiebreakers.join('|') !== summary.tiebreakers.join('|') || stage.tiebreakNote !== summary.tiebreakNote) && (
            <dl className={styles.details}><dt>這個階段的比序</dt><dd>{stage.tiebreakers.join(' → ')}<span className={styles.hint}>{stage.tiebreakNote}</span></dd></dl>
          )}
        </div>
        <div className={styles.timing}><RuleItems items={items.filter((item) => item.label === '時間' || item.label === '場地')} />
          {stage.estimateNote && <p className={styles.estimate}><Icon name="timer" size={14} />{stage.estimateNote}</p>}
        </div>
      </li>;
    })}</ol>
    <section className={`summary-block ${styles.tiebreak}`}>
      <h3 className={styles.title}>排名與同分處理</h3>
      <ol className={styles.tiebreakList}>{summary.tiebreakers.map((rule, index) => <li key={rule}><span className={styles.eyebrow}>第 {index + 1} 順位</span><span>{rule}</span></li>)}</ol>
      <p className={styles.muted}>{summary.tiebreakNote}</p>
    </section>
    {summary.estimateNote && <div className="summary-block"><Callout tone="info" title="估算時間" body={summary.estimateNote} /></div>}
  </div>;
}
