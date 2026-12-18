'use client';

import { STAGE_HAS_SCORES_ERROR } from '@/lib/stages/stage-has-scores';
import { useState } from 'react';
import { Button, Icon, Select } from '@/ds';
import { LEGACY_TIEBREAK_RULE, type TiebreakRule } from '@/lib/engine/tiebreak';
import { formatTiebreakOrder, parseTiebreakOrder, tiebreakPresetOf, tiebreakTraits } from '@/lib/engine/tiebreak-order';
import { NEW_STAGE_USES_ORDER_RULE } from '@/lib/stages/config';
import { shortTiebreakWords, tiebreakWords } from '@/lib/stages/ranking-text';
import { swissRankSummary } from '@participant/model/rankColumns';
import { LEGACY_SWISS_RANK_CRITERIA } from '@participant/model/view';
import {
  defaultOrder,
  fromPresetText,
  legacyLabel,
  ORDER_FIELD_LABELS,
  presetName,
  presetOptions,
  presetRule,
  renamedPreset,
  type OrderKind,
} from './order-field-model';
import { TiebreakOrderDialog } from './TiebreakOrderDialog';
import { TiebreakOrderHelp } from './TiebreakOrderHelp';
import styles from './tiebreak-order.module.css';

export function TiebreakOrderField({ id, kind, stageOrder, value, allowDraws = false, disabled = false, hasScores = false, error, onChange }: {
  id: string;
  kind: OrderKind;
  stageOrder: number;
  value?: TiebreakRule;
  allowDraws?: boolean;
  disabled?: boolean;
  hasScores?: boolean;
  error?: string;
  onChange: (rule: TiebreakRule) => void;
}) {
  const [helpOpen, setHelpOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  if (disabled && dialogOpen) setDialogOpen(false);

  const effective = value ?? LEGACY_TIEBREAK_RULE;
  const parsed = parseTiebreakOrder(effective);
  const order = parsed?.kind === kind ? parsed : null;
  const renamed = kind === 'rr-v1' ? renamedPreset(effective) : undefined;
  const preset = order ? tiebreakPresetOf(order) : renamed;
  const active = order ?? (renamed ? presetRule(renamed, 'playoff') : undefined);
  const legacy = active ? undefined : effective;
  const currentValue = preset ?? (legacy ? 'legacy' : 'custom');
  const currentName = preset ? presetName(preset) : legacy ? legacyLabel(legacy) : '自訂';
  const firstOrder = active ?? defaultOrder(kind);
  const options = NEW_STAGE_USES_ORDER_RULE ? presetOptions(kind) : [];
  const format = kind === 'rr-v1' ? 'round_robin' : 'swiss';
  const orderText = format === 'round_robin'
    ? tiebreakWords(effective, allowDraws, format)
    : order
      ? shortTiebreakWords(effective, allowDraws)
      : swissRankSummary(tiebreakTraits(effective).swissCriteria ?? LEGACY_SWISS_RANK_CRITERIA).order;
  const showOrder = disabled || legacy !== undefined || format === 'swiss';
  const scoreLocked = disabled && hasScores;

  return (
    <div className={styles.field}>
      <div className={styles.fieldLabel}>
        <label htmlFor={id}>{ORDER_FIELD_LABELS[kind]}</label>
        <TiebreakOrderHelp
          kind={kind} active={active} legacy={legacy} allowDraws={allowDraws}
          open={helpOpen} onOpenChange={setHelpOpen}
        />
      </div>
      <div className={styles.controls}>
        <Select
          id={id}
          size="lg"
          style={{ fontSize: 'var(--fs-sm)' }}
          value={currentValue}
          title={currentName}
          disabled={disabled || options.length === 0}
          invalid={Boolean(error)}
          aria-describedby={showOrder ? `${id}-order` : undefined}
          onChange={(event) => {
            const option = options.find(({ value }) => value === event.target.value);
            if (option && !disabled) onChange(formatTiebreakOrder(presetRule(option.value, firstOrder.end)));
          }}
        >
          {!options.some(({ value }) => value === currentValue) && (
            <option value={currentValue} disabled>{currentName}</option>
          )}
          {options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </Select>
        {NEW_STAGE_USES_ORDER_RULE && (
          <Button
            type="button"
            variant="secondary"
            disabled={disabled}
            onClick={() => {
              setHelpOpen(false);
              setDialogOpen(true);
            }}
          >
            自訂
          </Button>
        )}
      </div>
      {!preset && order?.from && <p className={styles.caption}>{fromPresetText(order.from)}</p>}
      {scoreLocked && <p className={`${styles.caption} ${styles.lockNotice}`}>
        <Icon name="lock" size={12} />{STAGE_HAS_SCORES_ERROR}
      </p>}
      {showOrder && <p id={`${id}-order`} className={scoreLocked ? `${styles.caption} ${styles.lockedOrder}` : styles.caption}>
        {orderText.join(' → ')}
      </p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {dialogOpen && !disabled && (
        <TiebreakOrderDialog
          initial={firstOrder}
          stageOrder={stageOrder}
          onCancel={() => setDialogOpen(false)}
          onApply={(next) => {
            setDialogOpen(false);
            if (renamed && next === formatTiebreakOrder(firstOrder)) return;
            if (next !== effective) onChange(next);
          }}
        />
      )}
    </div>
  );
}
