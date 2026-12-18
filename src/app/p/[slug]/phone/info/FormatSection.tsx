'use client';
import { useEffect, useRef, useState } from 'react';
import type { PublicStageSummaryV1, PublicTournamentV1 } from '@contract/v1';
import { stageInfo } from '@participant/ui/stageInfo';
import type { Lookup, TournamentInfo } from '@participant/model/view';
import { CircleHelpIcon } from '@/components/CircleHelpIcon';
import { Button, Icon } from '@/ds';
import { BottomSheet } from '../BottomSheet';
import { Line } from './Line';
import styles from './info.module.css';

/** Same display-only importance mapping as the App; public facts stay intact. */
export function FormatSection({ info, lookup, snapshot }: { info: TournamentInfo; lookup: Lookup; snapshot?: PublicTournamentV1 }) {
  const [selected, setSelected] = useState<{ stage: PublicStageSummaryV1; panel: 'details' | 'ranking' } | null>(null);
  const time = selected?.stage.items.find(({ label }) => label === '時間');
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (!selected) trigger.current?.focus({ preventScroll: true }); }, [selected]);

  function openPanel(button: HTMLButtonElement, stage: PublicStageSummaryV1, panel: 'details' | 'ranking') {
    trigger.current = button;
    setSelected({ stage, panel });
  }

  return <div className={styles.list}>
    {info.summaries.map((summary, index) => <div key={summary.divisionId ?? `all-${index}`} className={styles.formatStages}>
      {[...summary.stages].sort((a, b) => a.stageOrder - b.stageOrder).map(stage => {
        const { metrics, facts } = stageInfo(stage, snapshot);
        const format = lookup.stages.get(stage.stageId)?.format;
        const tiebreak = format === 'round_robin' || format === 'swiss';
        return <article key={stage.stageId} className={`${styles.card} ${styles.formatCard}`} data-info-stage={stage.stageId}>
          <div className={styles.head}>
            <h3 className={styles.cardTitle}>{stage.stageOrder}. {stage.name}</h3>
            <span className={styles.format}>{stage.formatLabel}</span>
            <Button variant="ghost" size="sm" className={styles.more}
              aria-label={`${stage.stageOrder}. ${stage.name}，${stage.formatLabel}，更多`} aria-haspopup="dialog"
              style={{ height: 'var(--tap-min)', padding: 0, border: 0, font: 'inherit', fontSize: 'var(--fs-sm)', letterSpacing: 'normal' }}
              onClick={event => openPanel(event.currentTarget, stage, 'details')}>
              更多<Icon name="5071-forward" size={18} />
            </Button>
          </div>
          <div className={styles.metricGrid}>{metrics.map(metric => <div key={metric.label} className={styles.metric} data-stage-metric><span>{metric.label}</span><strong>{metric.value}</strong></div>)}</div>
          {facts.map(fact => <div key={fact.label} data-stage-fact><Line {...fact} /></div>)}
          {tiebreak && !!stage.tiebreakers?.length && <div className={styles.line}>
            <div className={`${styles.label} ${styles.tiebreakLabel}`}>
              <span>比序</span>
              <Button variant="ghost" size="sm" className={styles.rankingHelp} aria-label="比序說明" aria-haspopup="dialog"
                style={{ width: 'var(--space-6)', height: 'var(--space-6)', minWidth: 0, minHeight: 0, padding: 0, border: 0, justifyContent: 'flex-start' }}
                onClick={event => openPanel(event.currentTarget, stage, 'ranking')}>
                <CircleHelpIcon />
              </Button>
            </div>
            <ol className={styles.tiebreakList}>{stage.tiebreakers.map((text, n) => <li key={`${n}-${text}`}>{text}</li>)}</ol>
          </div>}
        </article>;
      })}
    </div>)}
    {selected?.panel === 'details' && <BottomSheet title={`${selected.stage.stageOrder}. ${selected.stage.name}`} accessory={<span className={styles.format}>{selected.stage.formatLabel}</span>} onClose={() => setSelected(null)}>
      <div className={styles.list}>
        {time && <div data-stage-detail><Line {...time} /></div>}
        {stageInfo(selected.stage, snapshot).details.map(fact => <div key={fact.label} data-stage-detail><Line {...fact} /></div>)}
        {selected.stage.estimateNote && <p className={styles.note}>{selected.stage.estimateNote}</p>}
        {selected.stage.tiebreakNote && <p className={styles.note}>{selected.stage.tiebreakNote}</p>}
      </div>
    </BottomSheet>}
    {selected?.panel === 'ranking' && <BottomSheet title="比序說明" onClose={() => setSelected(null)}>
      <div className={styles.list}>
        <ol className={styles.tiebreakList}>{selected.stage.tiebreakers?.map((text, n) => <li key={`${n}-${text}`}>{text}</li>)}</ol>
        {selected.stage.tiebreakNote && <p className={styles.note}>{selected.stage.tiebreakNote}</p>}
      </div>
    </BottomSheet>}
  </div>;
}

export function OtherSection({ info }: { info: TournamentInfo }) {
  return <section className={styles.card}><Line label="日期" value={info.dates} />{info.venue?.trim() ? <Line label="場地" value={info.venue} /> : null}{info.hours.map(hours => <Line key={hours} label="時間" value={hours} />)}{info.units.map(unit => <Line key={unit.label} label={unit.label} value={unit.names.join('、')} />)}</section>;
}
