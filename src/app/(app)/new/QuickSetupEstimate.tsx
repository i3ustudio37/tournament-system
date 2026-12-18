import { Button, Callout, Icon } from '@/ds';
import { formatClockMinute as clock } from '@/lib/clock-text';
import { StageTimeline } from '@/components/organizer/StageTimeline';
import { quickSetupTimeline } from '@/lib/stages/timeline-model';
import type { QuickSetupDraft } from '@/lib/tournaments/quick-setup';
import type { QuickStep } from '@/lib/tournaments/quick-setup-draft';
import type { QuickEstimate } from '@/lib/tournaments/quick-setup-estimate';
import styles from './QuickSetup.module.css';

type FixStep = 'days' | 'courts' | 'divisions';

export function QuickSetupEstimate({ draft, estimate, goTo, disabled }: {
  draft: QuickSetupDraft;
  estimate: QuickEstimate;
  goTo: (step: QuickStep, index?: number) => void;
  disabled: boolean;
}) {
  const fixes: [FixStep, string][] = [];
  let title: string;
  const details: string[] = [];
  let focusDivision: number | undefined;
  const { missingFormats, missingTeamCounts } = estimate;

  if (estimate.status === 'fits') {
    title = `排得進，預計第 ${estimate.latest.dayIndex + 1} 天 ${clock(estimate.latest.minute)} 結束`;
  } else if (estimate.status === 'over') {
    let unplaced = 0;
    for (const [index, division] of estimate.divisions) {
      unplaced += division.unplaced;
      if (division.unplaced > 0 && focusDivision === undefined) focusDivision = index;
    }
    title = `還有 ${unplaced} 場排不進`;
    fixes.push(['days', '新增一天'], ['courts', '新增場地'], ['divisions', '修改組別']);
  } else {
    title = '尚無法預估';
    const missingItems = [
      estimate.days && '比賽日', estimate.courts && '場地', draft.divisions.length === 0 && '可預估的組別',
    ].filter(Boolean);
    const missingText = missingItems.length === 3 ? '比賽日、場地和可預估的組別' : missingItems.join('和');
    if (missingItems.length) details.push(`缺${missingText}，無法判斷是否排得進`);
    else if (estimate.invalidDivisions.length) details.push(`${estimate.invalidDivisions.join('、')}的估計隊數無法套用所選賽制`);
    if (estimate.days) fixes.push(['days', '新增一天']);
    if (estimate.courts) fixes.push(['courts', '新增場地']);
    if (draft.divisions.length === 0) fixes.push(['divisions', '新增組別']);
    else if (missingFormats.length) {
      fixes.push(['divisions', '選擇賽制']);
      focusDivision = missingFormats[0].index;
    } else if (missingTeamCounts.length) {
      fixes.push(['divisions', '填寫隊數']);
      focusDivision = missingTeamCounts[0].index;
    } else if (estimate.invalidDivisions.length) {
      fixes.push(['divisions', '修改組別']);
      const index = draft.divisions.findIndex(({ name }) => name === estimate.invalidDivisions[0]);
      if (index >= 0) focusDivision = index;
    }
  }
  const omission = estimate.status === 'missing' ? '' : '，未列入預估';
  if (missingFormats.length) details.push(`${missingFormats.map(({ name }) => name).join('、')}尚未選賽制${omission}`);
  if (missingTeamCounts.length) details.push(`${missingTeamCounts.map(({ name }) => name).join('、')}尚未填隊數${omission}`);

  return <>
    <Callout className={styles.result} data-tone={estimate.status}
      tone={estimate.status === 'fits' ? 'success' : estimate.status === 'over' ? 'warning' : 'info'}
      title={<span className={styles.resultTitle}>{title}</span>}
      body={details.length > 0 ? details.map((detail) => <p key={detail} className={styles.resultDetail}>{detail}</p>) : undefined}
      action={fixes.length > 0 ? fixes.map(([step, label]) => <Button key={step} type="button" variant="secondary"
        iconRight="chevron-right" disabled={disabled} onClick={() => goTo(step, step === 'divisions' ? focusDivision : undefined)}>
        {label}
      </Button>) : undefined} />
    {estimate.status === 'missing' ? <p className={styles.estimateNote}>可以先建立，之後在賽事設定補上。</p>
      : <Timeline estimate={estimate} draft={draft} />}
  </>;
}

function ResultIcon({ status }: { status: 'fits' | 'over' }) {
  return <span className={styles.resultIcon} data-tone={status} data-small role="img"
    aria-label={status === 'fits' ? '排得進' : '排不進'}>
    {status === 'over' ? '!' : <Icon name="check" size={14} />}
  </span>;
}

function Timeline({ estimate, draft }: { estimate: Exclude<QuickEstimate, { status: 'missing' }>; draft: QuickSetupDraft }) {
  const model = quickSetupTimeline(draft, estimate);
  const rowStatus = new Map(model.rows.flatMap(({ id, status }) => status
    ? [[id, <ResultIcon key={id} status={status === 'unplaced' ? 'over' : 'fits'} />] as const]
    : []));
  return <StageTimeline model={model} rowStatus={rowStatus} framed />;
}
