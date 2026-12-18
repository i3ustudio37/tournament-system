'use client';

import { useRef, useState } from 'react';
import { Button, Select } from '@/ds';
import { ProductDialog } from '@/components/ProductDialog';
import {
  formatTiebreakOrder,
  RR_ORDER_CODES,
  SWISS_ORDER_CODES,
  tiebreakPresetOf,
  type TiebreakOrderRule,
  type TiebreakOrderRuleString,
  type TiebreakPresetId,
} from '@/lib/engine/tiebreak-order';
import type { TieResolutionMethod } from '@/lib/engine/tiebreak';
import { TIEBREAK_ORDER_TERMS as TERMS } from '@/lib/stages/ranking-text';
import { fromPresetText, ORDER_FIELD_LABELS, presetOptions, presetRule } from './order-field-model';
import { TiebreakOrderHelp } from './TiebreakOrderHelp';
import { TiebreakOrderList } from './TiebreakOrderList';
import styles from './tiebreak-order.module.css';

export function TiebreakOrderDialog({ initial, stageOrder, onCancel, onApply }: {
  initial: TiebreakOrderRule;
  stageOrder: number;
  onCancel: () => void;
  onApply: (rule: TiebreakOrderRuleString) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [origin, setOrigin] = useState(() => tiebreakPresetOf(initial) ?? initial.from);
  const [helpOpen, setHelpOpen] = useState(false);
  const help = useRef<HTMLDivElement>(null);
  const preset = tiebreakPresetOf(draft);
  const title = ORDER_FIELD_LABELS[draft.kind];
  const formatLabel = draft.kind === 'rr-v1' ? '循環賽' : '瑞士制';
  const options = presetOptions(draft.kind);

  function selectPreset(id: TiebreakPresetId) {
    setDraft(presetRule(id, draft.end));
    setOrigin(id);
  }

  function updateEnd(end: TieResolutionMethod) {
    setDraft({ ...draft, end });
  }

  function apply() {
    const withOrigin: TiebreakOrderRule = draft.kind === 'rr-v1'
      ? { ...draft, from: origin === 'wc' ? undefined : origin }
      : { ...draft, from: origin === 'wc' ? origin : undefined };
    onApply(formatTiebreakOrder(withOrigin));
  }

  return (
    <div
      className={styles.dialog}
      data-order-kind={draft.kind}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape' && helpOpen) {
          event.preventDefault();
          event.stopPropagation();
          setHelpOpen(false);
          help.current?.querySelector('button')?.focus();
        }
      }}
    >
      <ProductDialog
        open
        width={560}
        compactControls
        eyebrow={`階段 ${stageOrder} · ${formatLabel}`}
        title={title}
        onClose={onCancel}
        footer={<>
          <Button type="button" variant="ghost" onClick={onCancel}>取消</Button>
          <Button type="button" variant="secondary" onClick={apply}>套用</Button>
        </>}
      >
        <div ref={help} className={styles.dialogHelp}>
          <TiebreakOrderHelp kind={draft.kind} open={helpOpen} onOpenChange={setHelpOpen} />
        </div>
        <div className={styles.dialogSettings}>
          <div className={styles.controls}>
            <Select
              size="lg"
              style={{ fontSize: 'var(--fs-sm)' }}
              aria-label={title}
              value={preset ?? 'custom'}
              onChange={(event) => {
                const option = options.find(({ value }) => value === event.target.value);
                if (option) selectPreset(option.value);
              }}
            >
              {!preset && <option disabled value="custom">自訂</option>}
              {options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </Select>
            {!preset && origin && (
              <Button type="button" variant="ghost" size="sm" iconLeft="undo-2" onClick={() => selectPreset(origin)}>
                還原預設
              </Button>
            )}
          </div>
          {!preset && origin && <p className={styles.caption}>{fromPresetText(origin)}</p>}
        </div>
        {draft.kind === 'rr-v1' ? (
          <TiebreakOrderList
            primary={TERMS.points} codes={RR_ORDER_CODES} terms={TERMS}
            criteria={draft.criteria} end={draft.end}
            onCriteriaChange={(criteria) => setDraft({ ...draft, criteria })}
            onEndChange={updateEnd}
          />
        ) : (
          <TiebreakOrderList
            primary={TERMS.wins} codes={SWISS_ORDER_CODES} terms={TERMS.swiss}
            criteria={draft.criteria} end={draft.end}
            onCriteriaChange={(criteria) => setDraft({ ...draft, criteria })}
            onEndChange={updateEnd}
          />
        )}
      </ProductDialog>
    </div>
  );
}
