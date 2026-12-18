import Link from 'next/link';
import { Icon } from '@/ds';
import { normalizeClockText } from '@/lib/clock-text';
import { formatEventDayTitle } from '@participant/model/event-day-title';
import { quickSetupCompletionEntries, type QuickSetupCompletion } from '@/lib/tournaments/quick-setup-completion';
import { quickSetupDates, type QuickSetupFields, type QuickStep } from '@/lib/tournaments/quick-setup-draft';
import type { QuickSlot } from '@/lib/tournaments/quick-setup-slots';
import styles from './QuickSetup.module.css';

export const STEP_LABELS = { name: '賽事', days: '比賽日', courts: '場地', divisions: '組別', estimate: '預估' };
const STEP_ICONS = { name: 'flag', days: 'calendar-days', divisions: 'users' };

export function QuickStepIcon({ step, size }: { step: QuickStep; size: number }) {
  if (step !== 'courts' && step !== 'estimate') return <Icon name={STEP_ICONS[step]} size={size} />;
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {step === 'courts' ? <><rect x="6" y="3" width="12" height="18" rx="1.5" /><path d="M6 12h12" /></>
      : <path d="M4 6h10M4 12h14M4 18h7" />}
  </svg>;
}
const SUMMARY_STEPS = ['days', 'courts', 'divisions'] as const;

export function daySlotSummary(slots: QuickSlot[], countOnly = false) {
  const breaks = slots.filter(({ kind }) => kind === 'break');
  return formatDayHours(slots[0].start, slots.at(-1)!.end, breaks, countOnly);
}

function formatDayHours(start: string, end: string, breaks: { start: string; end: string }[], countOnly: boolean) {
  const clock = (value: string) => normalizeClockText(value, { allowEndOfDay: true });
  const play = `${clock(start)}–${clock(end)}`;
  if (breaks.length === 0) return play;
  return breaks.length === 1 && !countOnly
    ? `${play} · 休息 ${clock(breaks[0].start)}–${clock(breaks[0].end)}`
    : `${play} · 休息 ${breaks.length} 段`;
}

interface SummaryHours {
  start: string;
  end: string;
  breaks: { start: string; end: string }[];
}

function daysSummary(dates: readonly string[], days: SummaryHours[]) {
  if (dates.length === 0 || dates.some((date) => !date)) return { value: '', details: [] };
  const value = formatEventDayTitle(dates);
  const groups: { from: number; to: number; key: string; hours: SummaryHours }[] = [];
  for (const [index, hours] of days.entries()) {
    const key = JSON.stringify(hours, (_, value) =>
      typeof value === 'string' ? normalizeClockText(value, { allowEndOfDay: true }) : value);
    const last = groups.at(-1);
    if (last?.key === key) last.to = index + 1;
    else groups.push({ from: index + 1, to: index + 1, key, hours });
  }
  const details = groups.map(({ from, to, hours }) => {
    const summary = formatDayHours(hours.start, hours.end, hours.breaks, groups.length > 1);
    if (groups.length === 1) return summary;
    const range = from === to ? from : `${from}–${to}`;
    return `第 ${range} 天 ${summary}`;
  });
  return { value, details };
}

export function SummaryIcon({ item }: { item: QuickStep }) {
  return <span className={styles.summaryIcon}><QuickStepIcon step={item} size={18} /></span>;
}

export function EventSummary({ fields, goTo, disabled, cardRef }: {
  fields: QuickSetupFields;
  goTo: (step: QuickStep) => void;
  disabled: boolean;
  cardRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { step, skipped, name, venue } = fields;
  const dates = skipped.includes('days') ? [] : quickSetupDates(fields);
  const names = skipped.includes('divisions') ? [] : fields.divisions.filter(({ name }) => name.trim());
  const teamTotal = names.reduce((total, { teamCount }) => total + (Number(teamCount) || 0), 0);
  const courts = !skipped.includes('courts') && (step === 'courts' || fields.answered.includes('courts'));
  const summaries = {
    days: daysSummary(dates, fields.daySlots.map((slots) => ({
      start: slots[0].start, end: slots.at(-1)!.end,
      breaks: slots.flatMap(({ kind, start, end }) => kind === 'break' ? [{ start, end }] : []),
    }))),
    courts: { value: courts ? `${fields.courtCount} 個場地` : '', details: [] },
    divisions: {
      value: names.length ? `${names.length} 組${teamTotal ? ` · 共 ${teamTotal} 隊` : ''}` : '',
      details: names.length ? [names.map(({ name }) => name).join('、')] : [],
    },
  };

  return <div className={styles.eventCard} data-event-card={step === 'estimate' ? 'horizontal' : 'vertical'}
    aria-label="目前的賽事設定" ref={cardRef}>
    <button className={styles.eventTop} type="button" disabled={disabled} onClick={() => goTo('name')}>
      <span className={styles.eventName}>{name.trim() || '賽事名稱'}</span>
      {venue.trim() && <span className={styles.eventVenue}><Icon name="map-pin" size={16} />{venue.trim()}</span>}
    </button>
    <ul className={styles.eventRows}>
      {SUMMARY_STEPS.map((item) => {
        const { value, details } = summaries[item];
        return <li key={item}>
          <button className={styles.eventRow} type="button" data-current={step === item || undefined}
            data-unset={!value || undefined} disabled={disabled} onClick={() => goTo(item)}>
            <SummaryIcon item={item} />
            <span>
              <span className={styles.summaryLabel}>{STEP_LABELS[item]}</span>
              <span className={styles.summaryValue}>{value || '尚未設定'}</span>
              {details.map((line) => <span className={styles.summaryDetail} key={line}>{line}</span>)}
            </span>
            {step !== 'estimate' && step !== item && value && <Icon name="chevron-right" size={16} />}
          </button>
        </li>;
      })}
    </ul>
  </div>;
}

export function NameSummary() {
  return <ul className={styles.nameRows}>
    {SUMMARY_STEPS.map((item) => <li key={item}>
      <SummaryIcon item={item} /><strong>{STEP_LABELS[item]}</strong><span>尚未設定</span>
    </li>)}
  </ul>;
}

export function QuickSetupDone({ completion, headingId }: { completion: QuickSetupCompletion; headingId: string }) {
  const { draft } = completion;
  const { overview, entries, missing } = quickSetupCompletionEntries(completion);
  const summary = [
    draft.name,
    draft.days.length ? `${draft.days.length} 天` : null,
    draft.courtCount ? `${draft.courtCount} 個場地` : null,
    draft.divisions.length ? `${draft.divisions.length} 組` : null,
  ];
  const missingId = headingId + '-missing';
  const stepsId = headingId + '-steps';

  return <section className={styles.doneCard} aria-labelledby={headingId}>
    <header className={styles.doneHead}>
      <svg width="56" height="56" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="32" fill="var(--crimson-50)" />
        <path d="M22 16h20v12a10 10 0 0 1-20 0z" fill="var(--brand-crimson)" />
        <path d="M22 19h-5v3a6 6 0 0 0 6 6M42 19h5v3a6 6 0 0 1-6 6" stroke="var(--brand-crimson)" strokeWidth="2.5" fill="none" />
        <path d="M32 38v7M25 48h14" stroke="var(--brand-ink)" strokeWidth="3" strokeLinecap="round" />
      </svg>
      <h2 id={headingId} tabIndex={-1}>賽事已建立</h2>
    </header>
    <dl className={styles.doneSummary}>
      {(['name', ...SUMMARY_STEPS] as const).map((item, index) => <div key={item} data-unset={!summary[index] || undefined}>
        <dt>{STEP_LABELS[item]}</dt>
        <dd>{summary[index] ?? '尚未設定'}</dd>
      </div>)}
    </dl>
    <div className={styles.doneSteps}>
      <h3 id={stepsId}>接下來在完整設定進行</h3>
      <ol aria-labelledby={stepsId}>
        {entries.map(({ label, href, divisions }, index) => <li key={label} className={styles.doneStep}>
          <span className={styles.doneStepNumber} aria-hidden="true">{index + 1}</span>
          <Link className={styles.doneStepLink} href={href} prefetch={false} data-completion-entry
            aria-describedby={index === 3 ? missingId : undefined}>
            {label}
          </Link>
          <Icon name="chevron-right" size={18} />
          {!!divisions?.length && <div className={styles.doneChips}>
            {divisions.map(({ name, href }) => <Link key={href} href={href} prefetch={false}>{name}</Link>)}
          </div>}
          {index === 3 && missing && <p className={styles.doneMissing} id={missingId}>{missing}</p>}
        </li>)}
      </ol>
    </div>
    <p className={styles.doneDefaults}>每場時間、計分方式、競賽規程使用預設值，各組使用所有場地。可在完整設定修改。</p>
    <div className={styles.doneActions}>
      <Link className={styles.donePrimary} href={overview} prefetch={false} data-completion-primary>
        進入完整設定<Icon name="arrow-right" size={16} />
      </Link>
    </div>
  </section>;
}
