'use client';

import { useId, useLayoutEffect, useState } from 'react';
import { ClockInput } from '@/components/ClockInput';
import { Button, Callout, Checkbox, CourtTile, Field, Icon, IconButton, Input, Stepper } from '@/ds';
import { END_OF_DAY_MINUTE, parseClockText } from '@/lib/clock-text';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import { DIVISION_NAME_MAX_LENGTH, DUPLICATE_EVENT_DAY_ERROR, FIRST_EVENT_DAY_DATE, LAST_EVENT_DAY_DATE } from '@/lib/divisions/validate';
import { formatSettingsDayDate } from '@/lib/settings-steps';
import { LIMITS } from '@/lib/stages/config';
import { STAGE_TEMPLATES } from '@/lib/stages/templates';
import { MAX_TEAMS } from '@/lib/teams/types';
import {
  addQuickDay, changeQuickDayDate, MAX_QUICK_DIVISIONS, newQuickDivision, quickSetupDates,
  removeQuickDay, toggleQuickDivisionDay, type QuickDivisionFields, type QuickSetupFields,
} from '@/lib/tournaments/quick-setup-draft';
import {
  addQuickSlot, canSetQuickBreak, quickSlotDeleteIssue, quickSlotIssue, removeQuickSlot, setQuickSlotKind, updateQuickSlotTime, type QuickSlot,
} from '@/lib/tournaments/quick-setup-slots';
import { NAME_MAX_LENGTH, VENUE_MAX_LENGTH } from '@/lib/tournaments/validate';
import { daySlotSummary, NameSummary } from './QuickSetupSummary';
import styles from './QuickSetup.module.css';

type QuestionProps = { fields: QuickSetupFields; update: (fields: QuickSetupFields) => void };

export function NameQuestion({ fields, update, cardRef }: QuestionProps & {
  cardRef: React.RefObject<HTMLDivElement | null>;
}) {
  const id = useId();
  return <div className={styles.nameCard} ref={cardRef} data-name-card>
    <div className={styles.nameTop}>
      <Field className={styles.nameField} label="賽事名稱" htmlFor={id + '-name'} required>
        <Input id={id + '-name'} required maxLength={NAME_MAX_LENGTH} value={fields.name}
          onChange={(event) => update({ ...fields, name: event.currentTarget.value })} />
      </Field>
      <div className={styles.venueField}>
        <Input id={id + '-venue'} aria-label="地點" iconLeft="map-pin" maxLength={VENUE_MAX_LENGTH}
          value={fields.venue} placeholder="地點" onChange={(event) => update({ ...fields, venue: event.currentTarget.value })} />
      </div>
    </div>
    <NameSummary />
  </div>;
}

export function DaysQuestion({ fields, update, initialOpen }: QuestionProps & { initialOpen?: number }) {
  const dayId = useId();
  const dateHintId = dayId + '-date-hint';
  const focusFirstDate = () => document.getElementById(dayId + '0-date')?.focus();
  const { daySlots } = fields;
  const dates = quickSetupDates(fields);
  const [open, setOpen] = useState<number | null>(() =>
    initialOpen ?? Math.max(0, daySlots.findIndex((slots) => slots.some(quickSlotIssue))));
  const [needsDate, setNeedsDate] = useState(false);
  const [midnightDay, setMidnightDay] = useState<number | null>(null);
  const added = addQuickDay(fields);

  useLayoutEffect(() => {
    if (needsDate && open === 0) document.getElementById(dayId + '0-date')?.focus();
  }, [dayId, needsDate, open]);

  function updateSlots(day: number, slots: QuickSlot[]) {
    setMidnightDay(null);
    update({ ...fields, daySlots: daySlots.map((previous, index) => index === day ? slots : previous) });
  }

  function addDay() {
    if (!dates[0]) {
      setOpen(0);
      setNeedsDate(true);
      setMidnightDay(null);
      focusFirstDate();
      return;
    }
    setMidnightDay(null);
    setOpen(daySlots.length);
    update(added);
  }

  return <div className={styles.cards}>
    {daySlots.map((slots, day) => {
      const expanded = open === day;
      const date = dates[day];
      const duplicate = !!date && dates.filter((entry) => entry === date).length > 1;
      const label = `第 ${day + 1} 天`;
      const panelId = dayId + day;
      const addSlot = expanded ? addQuickSlot(slots) : slots;
      const atMidnight = parseClockText(slots.at(-1)?.end, { allowEndOfDay: true }) === END_OF_DAY_MINUTE;
      return <div key={day} className={styles.dayCard} data-expanded={expanded} data-day-card>
        <div className={styles.dayHead}>
          <strong className={styles.dayNumber}>{label}</strong>
          {!expanded && <DayDate date={date} />}
          {!expanded && <span className={styles.daySummary}>{daySlotSummary(slots)}</span>}
          {!expanded && slots.some(quickSlotIssue) && <span className={styles.smallWarning} role="img" aria-label="時段有誤">!</span>}
          <IconButton type="button" icon={expanded ? 'chevron-up' : 'chevron-down'} variant="ghost" size="sm"
            aria-controls={panelId} aria-expanded={expanded} aria-label={`${expanded ? '收合' : '展開'}${label}`}
            onClick={() => {
              setOpen(expanded ? null : day);
              setNeedsDate(false);
              setMidnightDay(null);
            }} />
          {daySlots.length > 1
            ? <IconButton type="button" icon="trash-2" variant="ghost" size="sm" aria-label={`刪除${label}`}
                onClick={() => {
                  if (expanded) setOpen(Math.max(0, day - 1));
                  else if (open !== null && day < open) setOpen(open - 1);
                  setMidnightDay(null);
                  update(removeQuickDay(fields, day));
                }} />
            : null}
        </div>
        {expanded && day === 0 && needsDate && <p id={dateHintId} className={styles.error} role="status">
          請先選擇第 1 天的日期
        </p>}
        <div id={panelId} hidden={!expanded}>
          {expanded && <div className={styles.slots}>
            <div style={{ maxWidth: '18rem' }}>
              <Field label="日期" htmlFor={panelId + '-date'} required>
                <Input id={panelId + '-date'} type="date" aria-label={day === 0 ? "第一個比賽日" : `${label}日期`}
                  aria-describedby={needsDate && day === 0 ? dateHintId : undefined}
                  invalid={duplicate} aria-invalid={duplicate || undefined}
                  min={FIRST_EVENT_DAY_DATE} max={LAST_EVENT_DAY_DATE} value={date}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    const next = changeQuickDayDate(fields, day, value);
                    const updatedDates = quickSetupDates(next);
                    const newIndex = updatedDates.indexOf(value);
                    setOpen(newIndex === updatedDates.lastIndexOf(value) ? newIndex : day);
                    if (value) setNeedsDate(false);
                    setMidnightDay(null);
                    update(next);
                  }} />
              </Field>
            </div>
            {duplicate && <Callout tone="danger" role="status" title={DUPLICATE_EVENT_DAY_ERROR} />}
            {slots.map((slot, index) => <SlotRow key={index} slot={slot} index={index} dayLabel={label} slots={slots}
              update={(next) => updateSlots(day, next)} />)}
            <Button className={styles.addSlot} variant="ghost" iconLeft="plus" disabled={!atMidnight && addSlot === slots}
              onClick={() => atMidnight ? setMidnightDay(day) : updateSlots(day, addSlot)}>新增時段</Button>
            {midnightDay === day && <p className={styles.error} role="status">已到 24:00，無法新增時段</p>}
          </div>}
        </div>
      </div>;
    })}
    <Button className={styles.dashed} variant="ghost" iconLeft="plus" disabled={!!dates[0] && added === fields}
      onClick={addDay}>新增一天</Button>
  </div>;
}

function DayDate({ date }: { date?: string }) {
  return date ? <time className={styles.dayDate} dateTime={date}>{formatSettingsDayDate(date)}</time>
    : <span className={styles.dayDate}>尚未設定日期</span>;
}

function SlotRow({ slot, slots, index, dayLabel, update }: {
  slot: QuickSlot; slots: QuickSlot[]; index: number; dayLabel: string; update: (next: QuickSlot[]) => void;
}) {
  const id = useId();
  const label = `${dayLabel}第 ${index + 1} 個時段`;
  const issue = quickSlotIssue(slot);
  const deleteIssue = quickSlotDeleteIssue(slots, index);
  function timeInput(field: 'start' | 'end') {
    const invalid = issue?.field === field;
    const change = (value: string) => update(updateQuickSlotTime(slots, index, field, value));
    return <div className={styles.slotTime} data-invalid={invalid || undefined}>
      <ClockInput aria-label={`${label}${field === 'start' ? '開始時間' : '結束時間'}`}
        aria-describedby={invalid ? id : undefined} invalid={invalid} value={slot[field]} allowEndOfDay={field === 'end'}
        onChange={(event) => change(event.currentTarget.value)} onValueChange={change} />
    </div>;
  }
  return <div className={styles.slot} data-kind={slot.kind}>
    <div className={styles.slotKinds} role="group" aria-label={`${label}類型`}>
      {([['game', '比賽', 'circle-dot'], ['break', '休息', 'coffee']] as const).map(([kind, text, icon]) => (
        <button key={kind} type="button" data-kind={kind} aria-pressed={slot.kind === kind}
          disabled={kind === 'break' && !canSetQuickBreak(slots, index)}
          onClick={() => update(setQuickSlotKind(slots, index, kind))}><Icon name={icon} size={14} />{text}</button>
      ))}
    </div>
    {timeInput('start')}
    <span className={styles.timeDash} aria-hidden="true">–</span>
    {timeInput('end')}
    {issue && <span className={styles.slotError} id={id}>
      <span className={styles.smallWarning} aria-hidden="true">!</span>{issue.message}
    </span>}
    {deleteIssue && <span className={styles.slotError} id={`${id}-delete`}>{deleteIssue}</span>}
    <IconButton className={styles.slotDelete} type="button" icon="x" variant="ghost" size="sm"
      disabled={slots.length === 1 || deleteIssue !== null} aria-describedby={deleteIssue ? `${id}-delete` : undefined}
      aria-label={`刪除${label}`} onClick={() => update(removeQuickSlot(slots, index))} />
  </div>;
}

export function CourtsQuestion({ fields, update }: QuestionProps) {
  const max = LIMITS.courts.max;
  const change = (courtCount: number) => update({ ...fields, courtCount });
  return <div className={styles.courtPanel}>
    <Stepper className={styles.stepper} value={fields.courtCount} min={1} max={max} unit="個" valueWidth="var(--court-count-width)"
      decrementLabel="減少一個場地" incrementLabel="新增場地"
      onChange={change} />
    <div className={styles.courts}>
      {Array.from({ length: fields.courtCount }, (_, index) => (
        <CourtTile key={index} className={styles.courtTile} label={<b>{index + 1}</b>} readOnly aria-hidden="true"
          style={{ width: 44, height: 64, borderWidth: 2, borderColor: 'var(--text)', borderRadius: 6 }} />
      ))}
      <IconButton type="button" className={styles.addCourt} icon="plus" aria-label="新增場地"
        disabled={fields.courtCount >= max} onClick={() => change(fields.courtCount + 1)} />
    </div>
  </div>;
}

export function DivisionsQuestion({ fields, update, initialOpen }: QuestionProps & { initialOpen?: number }) {
  const [open, setOpen] = useState<number | null>(initialOpen ?? 0);
  const { divisions } = fields;
  const dates = fields.skipped.includes('days') ? null : quickSetupDates(fields);
  function changeDivision(index: number, change: Partial<QuickDivisionFields>) {
    update({ ...fields, divisions: divisions.map((division, i) => i === index ? { ...division, ...change } : division) });
  }
  function remove(index: number) {
    if (index === open) setOpen(divisions.length > 1 ? Math.min(index, divisions.length - 2) : null);
    else if (open !== null && index < open) setOpen(open - 1);
    update({ ...fields, divisions: divisions.filter((_, i) => i !== index) });
  }

  return <div className={styles.cards}>
    {divisions.map((division, index) => <DivisionCard key={index} index={index} division={division}
      dates={dates} toggleDay={(dayNo) => update(toggleQuickDivisionDay(fields, index, dayNo))}
      expanded={open === index} toggle={() => setOpen(open === index ? null : index)}
      change={(change) => changeDivision(index, change)} remove={() => remove(index)} />)}
    <Button className={styles.dashed} variant="ghost" iconLeft="plus" disabled={divisions.length >= MAX_QUICK_DIVISIONS}
      onClick={() => {
        setOpen(divisions.length);
        update({ ...fields, divisions: [...divisions, newQuickDivision(fields.daySlots.length)] });
      }}>新增組別</Button>
    <p className={styles.courtNote}><Icon name="info" size={16} />各組預設使用所有場地，可在完整設定修改</p>
  </div>;
}

const DEFER_TEMPLATE = '賽制之後再選';

function DivisionCard({ division, index, expanded, toggle, change, remove, dates, toggleDay }: {
  division: QuickDivisionFields; index: number; expanded: boolean; toggle: () => void;
  change: (delta: Partial<QuickDivisionFields>) => void; remove: () => void;
  dates: string[] | null; toggleDay: (dayNo: number) => void;
}) {
  const id = useId();
  const label = division.name.trim() || `第 ${index + 1} 組`;
  const format = division.templateId === null ? DEFER_TEMPLATE
    : division.templateId === 'groups-round-robin-final' ? '循環＋單敗' : '雙敗＋單敗';
  return <div className={styles.divisionCard} data-division-card data-expanded={expanded}>
    <div className={styles.divisionHead}>
      {expanded ? <>
        <Field className={styles.divisionName} label="組別名稱" htmlFor={id + '-name'}>
          <Input id={id + '-name'} maxLength={DIVISION_NAME_MAX_LENGTH} value={division.name}
            onChange={(event) => change({ name: event.currentTarget.value })} />
        </Field>
        <Field className={styles.divisionCount} label="估計隊數" htmlFor={id + '-count'}>
          <div className={styles.teamCount}>
            <Input id={id + '-count'} type="number" min={2} max={MAX_TEAMS} step={1} value={division.teamCount}
              onChange={(event) => change({ teamCount: event.currentTarget.value })} />
            <span aria-hidden="true">隊</span>
          </div>
        </Field>
      </> : <>
        <strong>{label}</strong>
        <span className={styles.divisionSummary}>{division.teamCount ? `${division.teamCount} 隊 · ` : ''}{format}</span>
      </>}
      <IconButton type="button" icon={expanded ? 'chevron-up' : 'chevron-down'} variant="ghost" size={expanded ? 'md' : 'sm'}
        aria-label={`${expanded ? '收合' : '展開'}${label}`} aria-expanded={expanded} aria-controls={id}
        onClick={toggle} />
      <IconButton type="button" icon="trash-2" variant="ghost" size={expanded ? 'md' : 'sm'}
        aria-label={`刪除${label}`} onClick={remove} />
    </div>
    <div id={id} className={styles.divisionOptions} hidden={!expanded}>
      {expanded && dates && dates.length > 1 && <div className={styles.divisionDays} role="group" aria-labelledby={id + '-days'}>
        <strong id={id + '-days'}>比賽日</strong>
        <div className={styles.divisionDayOptions}>
          {dates.map((date, dayIndex) => {
            const dayNo = dayIndex + 1;
            const checked = division.dayNos.includes(dayNo);
            const locked = checked && division.dayNos.length === 1;
            return <div key={date} className={styles.divisionDay}>
              <Checkbox checked={checked} disabled={locked} label={<>
                <input type="checkbox" checked={checked} aria-disabled={locked || undefined}
                  onChange={() => { if (!locked) toggleDay(dayNo); }} />
                第 {dayNo} 天 {shortDateWithWeekday(date)}
              </>} />
            </div>;
          })}
        </div>
      </div>}
      <fieldset className={styles.templates} aria-label={`${label}賽制`}>
        {expanded && [...STAGE_TEMPLATES, { id: null, label: DEFER_TEMPLATE }].map(({ id: templateId, label }) => (
          <label key={templateId ?? 'later'} className={styles.template} data-later={templateId === null || undefined}
            data-selected={division.templateId === templateId || undefined}>
            <input type="radio" name={id + '-template'} aria-label={label}
              aria-describedby={templateId === null ? id + '-deferred' : undefined} checked={division.templateId === templateId}
              onChange={() => change({ templateId })} />
            {templateId === null ? <>
              <span className={styles.templateClock}><Icon name="clock" size={22} /></span>
              <strong>{DEFER_TEMPLATE}</strong>
              <small id={id + '-deferred'}>先建立組別，加入隊伍後再到賽制步驟選擇</small>
            </> : <>
              <TemplateHalf label="預賽" kind={templateId === 'groups-round-robin-final' ? 'round' : 'double'} />
              <TemplateHalf label="決賽" kind="single" />
            </>}
          </label>
        ))}
      </fieldset>
    </div>
  </div>;
}

const FORMAT = { round: '分組循環', double: '分組雙敗', single: '單敗' };

function TemplateHalf({ label, kind }: { label: '預賽' | '決賽'; kind: keyof typeof FORMAT }) {
  return <span className={styles.templateHalf} aria-hidden="true">
    <span className={styles.stagePill} data-final={label === '決賽' || undefined}>{label}</span>
    <span className={styles.formatDiagram}>
      <svg viewBox="0 0 64 48" aria-hidden="true">
        {kind === 'round' && <>
          <rect x="6" y="2" width="52" height="44" rx="8" fill="var(--surface)" stroke="var(--text)" strokeWidth="1.8" />
          <path d="M18 12H46V36H18ZM18 12L46 36M46 12L18 36" fill="none" stroke="var(--text)" strokeWidth="1.4" />
          <circle cx="18" cy="12" r="5" fill="var(--text)" />
          <circle cx="46" cy="12" r="5" fill="var(--text)" />
          <circle cx="18" cy="36" r="5" fill="var(--text)" />
          <circle cx="46" cy="36" r="5" fill="var(--text)" />
        </>}
        {kind === 'double' && <>
          <g fill="none" strokeLinejoin="round" strokeWidth="2.2">
            <path d="M6 4h16v10H6M22 9h12v13h12" stroke="var(--text)" />
            <path d="M6 30h16v12H6M22 36h12V22" stroke="var(--text-subtle)" strokeDasharray="4 3" />
          </g>
          <circle cx="52" cy="22" r="6" fill="var(--text)" />
        </>}
        {kind === 'single' && <>
          <path d="M10 10h16v28H10M26 24h14" fill="none" stroke="var(--text)" strokeWidth="2.4"
            strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="47" cy="24" r="7" fill="var(--danger)" />
        </>}
      </svg>
    </span>
    <strong>{FORMAT[kind]}</strong>
  </span>;
}
