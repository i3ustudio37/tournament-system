'use client';

import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AppIdentity, BrandFooter } from '@/components/AppIdentity';
import { Button, Icon } from '@/ds';
import type { QuickSetupCompletion } from '@/lib/tournaments/quick-setup-completion';
import {
  canSkipQuickSetup, canSubmitQuickSetup, checkQuickSetup, quickSetupDates, QUICK_STEPS, type QuickSetupFields, type QuickStep,
} from '@/lib/tournaments/quick-setup-draft';
import { estimateQuickSetup } from '@/lib/tournaments/quick-setup-estimate';
import { quickSlotIssue } from '@/lib/tournaments/quick-setup-slots';
import type { QuickSetupDraft } from '@/lib/tournaments/quick-setup';
import { QuickSetupEstimate } from './QuickSetupEstimate';
import { CourtsQuestion, DaysQuestion, DivisionsQuestion, NameQuestion } from './QuickSetupQuestions';
import { EventSummary, QuickSetupDone, QuickStepIcon, STEP_LABELS } from './QuickSetupSummary';
import styles from './QuickSetup.module.css';

const QUESTIONS = {
  name: '這場比賽叫什麼？',
  days: '比賽哪幾天、幾點到幾點？',
  courts: '有幾個場地可以同時比？',
  divisions: '要分哪些組別？',
  estimate: '預估',
};

export const QUICK_SETUP_ERROR = '無法建立賽事，請稍後再試。';

export function QuickSetupWizard({
  initial, initialOpen, onChange, onSubmit, pending = false, disabled = false, submitError, completion, specimen = false,
}: {
  initial: QuickSetupFields;
  initialOpen?: number;
  onChange?: (fields: QuickSetupFields) => void;
  onSubmit?: (draft: QuickSetupDraft, skip: boolean) => void;
  pending?: boolean;
  disabled?: boolean;
  submitError?: string | null;
  completion?: QuickSetupCompletion;
  specimen?: boolean;
}) {
  const [fields, setFields] = useState<QuickSetupFields>(() => ({ ...initial, dayDates: quickSetupDates(initial) }));
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(initialOpen);
  const [questionVersion, setQuestionVersion] = useState(0);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const nameCardRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const morphFrom = useRef<DOMRect | null>(null);
  const focusHeading = useRef(false);
  const { step, skipped, answered } = fields;
  const index = QUICK_STEPS.indexOf(step);
  const isEstimate = step === 'estimate';
  const checkedEstimate = useMemo(() => isEstimate ? checkQuickSetup(fields, 'estimate') : null, [fields, isEstimate]);
  const estimate = useMemo(() => checkedEstimate?.ok ? estimateQuickSetup(checkedEstimate.value) : null, [checkedEstimate]);
  const blocked = disabled || pending;
  const nameValid = canSkipQuickSetup(fields);
  const dayHasError = step === 'days' && fields.daySlots.some((slots) => slots.some(quickSlotIssue));

  useLayoutEffect(() => {
    const from = morphFrom.current;
    if (focusHeading.current || completion) {
      focusHeading.current = false;
      scrollRef.current?.scrollTo?.(0, 0);
      const target = headingRef.current ?? scrollRef.current?.querySelector<HTMLElement>('h2');
      target?.focus({ preventScroll: true });
    }
    const card = summaryRef.current;
    morphFrom.current = null;
    if (!from || !card || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const to = card.getBoundingClientRect();
    if (to.width === 0 || to.height === 0) return;
    card.style.setProperty('--morph-x', `${from.left - to.left}px`);
    card.style.setProperty('--morph-y', `${from.top - to.top}px`);
    card.style.setProperty('--morph-scale-x', String(from.width / to.width));
    card.style.setProperty('--morph-scale-y', String(from.height / to.height));
    card.dataset.morph = 'true';
    card.addEventListener('animationend', () => { delete card.dataset.morph; }, { once: true });
  }, [step, questionVersion, completion]);

  function update(next: QuickSetupFields) {
    setFields(next);
    onChange?.(next);
    setError(null);
  }

  function goTo(next: QuickStep, nextOpen?: number, nextFields: QuickSetupFields = fields) {
    if (blocked || (next !== 'name' && !nameValid)) return;
    const checked = next === 'estimate' ? checkQuickSetup(nextFields, next) : null;
    if (step === 'name' && next === 'days') morphFrom.current = nameCardRef.current?.getBoundingClientRect() ?? null;
    focusHeading.current = (checked?.ok === false ? checked.step : next) !== step;
    if (checked && !checked.ok) {
      update({ ...nextFields, step: checked.step });
      setOpen('index' in checked ? checked.index : undefined);
      setError(checked.message);
      setQuestionVersion((version) => version + 1);
      return;
    }
    if (next !== step || nextOpen !== undefined) {
      setOpen(nextOpen);
      setQuestionVersion((version) => version + 1);
    }
    update({ ...nextFields, step: next });
  }

  function answer(nextSkipped: QuickSetupFields['skipped']) {
    if (step === 'estimate') return;
    const nextAnswered = [...answered.filter((item) => item !== step), step];
    const next = QUICK_STEPS[index + 1];
    goTo(next, undefined, { ...fields, answered: nextAnswered, skipped: nextSkipped });
  }

  function advance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || dayHasError) return;
    if (isEstimate) {
      if (checkedEstimate?.ok && estimate) onSubmit?.(checkedEstimate.value, false);
      return;
    }
    const nextSkipped = skipped.filter((item) => item !== step);
    const checked = checkQuickSetup({ ...fields, skipped: nextSkipped }, step);
    if (!checked.ok) {
      setError(checked.message);
      if ('index' in checked && checked.index !== undefined) {
        setOpen(checked.index);
        setQuestionVersion((version) => version + 1);
      }
      return;
    }
    answer(nextSkipped);
  }

  function skipQuestion() {
    if (step === 'name' || step === 'estimate') return;
    answer([...skipped.filter((item) => item !== step), step]);
  }

  function skipSetup() {
    const checked = checkQuickSetup(fields, 'name');
    if (checked.ok && !blocked) onSubmit?.(checked.value, true);
  }

  const visibleError = error ?? submitError ?? (checkedEstimate?.ok === false ? checkedEstimate.message : null);
  const nextDisabled = !canSubmitQuickSetup(blocked, nameValid && !dayHasError && (!isEstimate || estimate !== null));
  const nextLabel = isEstimate ? estimate?.status === 'over' ? '先照這樣建立' : '建立賽事'
    : step === 'divisions' ? '看預估' : '下一題';

  const actions = <div className={styles.actions}>
    {index > 0 && <Button variant="ghost" className={styles.previous} iconLeft="arrow-left" disabled={blocked}
      onClick={() => goTo(QUICK_STEPS[index - 1])}>上一題</Button>}
    {index > 0 && !isEstimate && <Button variant="secondary" disabled={blocked} onClick={skipQuestion}>略過這項</Button>}
    <Button type="submit" disabled={nextDisabled} iconRight="arrow-right">{nextLabel}</Button>
  </div>;

  return <form className={styles.wizard} data-step={completion ? 'done' : step} onSubmit={advance} noValidate aria-busy={pending || undefined}>
    <header className={styles.header}>
      <AppIdentity compact className={styles.identity} />
      <h1>快速建立賽事</h1>
      {!completion && <Button className={styles.skipSetup} variant="ghost" iconRight="arrow-right"
        disabled={!canSubmitQuickSetup(blocked, nameValid)} onClick={skipSetup}>略過，進入完整設定</Button>}
    </header>
    <nav className={styles.progress} aria-label="快速建立進度">
      <ol>
        {QUICK_STEPS.map((item, itemIndex) => {
          const done = !!completion || (item !== 'estimate' && answered.includes(item));
          const current = !completion && step === item;
          const content = <><span className={styles.progressIcon}>
            {done && !current ? <Icon name="check" size={18} strokeWidth={2.5} /> : <QuickStepIcon step={item} size={18} />}
          </span>{STEP_LABELS[item]}</>;
          return <Fragment key={item}>
            {itemIndex > 0 && <li aria-hidden="true" className={styles.connector}
              data-done={(done || current) && (!!completion || answered.some((answer) => answer === QUICK_STEPS[itemIndex - 1])) || undefined} />}
            <li aria-current={current ? 'step' : undefined} data-current={current || undefined} data-done={done || undefined}>
              {done && !current && !completion ? <button type="button" disabled={blocked} onClick={() => goTo(item)}>{content}</button> : <span>{content}</span>}
            </li>
          </Fragment>;
        })}
      </ol>
    </nav>
    <main className={styles.main} ref={scrollRef} aria-labelledby={headingId}>
      {completion ? <div className={styles.doneLayout}><QuickSetupDone completion={completion} headingId={headingId} /></div>
        : <div className={styles.layout} data-layout={step}>
          <section className={styles.question} key={questionVersion}>
            {isEstimate
              ? <><h2 id={headingId} tabIndex={-1} ref={headingRef} className="sr-only">{QUESTIONS.estimate}</h2>
                <EventSummary fields={fields} goTo={goTo} disabled={blocked} cardRef={summaryRef} />
                {estimate && checkedEstimate?.ok && <QuickSetupEstimate draft={checkedEstimate.value}
                  estimate={estimate} goTo={goTo} disabled={blocked} />}</>
              : <>
                <div className={styles.questionHeading}>
                  {step !== 'name' && <span><QuickStepIcon step={step} size={28} /></span>}
                  <h2 id={headingId} tabIndex={-1} ref={headingRef}>{QUESTIONS[step]}</h2>
                </div>
                <fieldset className={styles.fields} disabled={blocked}>
                  {step === 'name' && <NameQuestion fields={fields} update={update} cardRef={nameCardRef} />}
                  {step === 'days' && <DaysQuestion fields={fields} update={update} initialOpen={open} />}
                  {step === 'courts' && <CourtsQuestion fields={fields} update={update} />}
                  {step === 'divisions' && <DivisionsQuestion fields={fields} update={update} initialOpen={open} />}
                </fieldset>
              </>}
            {visibleError && <p className={styles.error} role="alert">{visibleError}</p>}
            {step === 'name' && <p className={styles.scope}>先建立賽事、比賽日、場地與組別；隊伍、賽制與賽程建立後在完整設定進行</p>}
            {actions}
          </section>
          {step !== 'name' && !isEstimate && <aside className={styles.side}>
            <EventSummary fields={fields} goTo={goTo} disabled={blocked} cardRef={summaryRef} />
          </aside>}
        </div>}
    </main>
    {specimen && <BrandFooter className={styles.specimenFooter} />}
  </form>;
}
