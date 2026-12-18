'use client';

import { HelpPopover } from '@/ds';
import {
  isRelatedOrderCode,
  RR_ORDER_CODES,
  SWISS_ORDER_CODES,
  type TiebreakOrderRule,
} from '@/lib/engine/tiebreak-order';
import { LEGACY_TIEBREAK_RULE, type TiebreakRule } from '@/lib/engine/tiebreak';
import { parseSwissRule, usesOpponents } from '@/lib/engine/swiss-ranking';
import {
  SWISS_CRITERION_HINTS,
  SWISS_CRITERION_LABELS,
  swissByeWords,
  tiebreakWords,
  TIEBREAK_ORDER_TERMS as TERMS,
} from '@/lib/stages/ranking-text';
import { LEGACY_SWISS_RANK_CRITERIA } from '@participant/model/view';
import type { OrderKind } from './order-field-model';
import styles from './tiebreak-order.module.css';

export type OrderTerm = { full: string; description: string; short?: string };

function orderTerms(kind: OrderKind, active?: TiebreakOrderRule): OrderTerm[] {
  const ending = active ? [TERMS[active.end]] : [TERMS.playoff, TERMS.lot];
  if (kind === 'rr-v1') {
    const criteria = active?.kind === 'rr-v1' ? active.criteria : RR_ORDER_CODES;
    return [
      TERMS.points,
      ...(criteria.some(isRelatedOrderCode) ? [TERMS.related] : []),
      ...criteria.map((code) => TERMS[code]),
      ...ending,
    ];
  }

  const criteria = active?.kind === 'swiss-v3' ? active.criteria : SWISS_ORDER_CODES;
  return [
    TERMS.wins,
    ...criteria.map((code) => TERMS.swiss[code]),
    TERMS.bye,
    ...ending,
  ];
}

function legacyTerms(kind: OrderKind, rule: TiebreakRule, allowDraws: boolean): OrderTerm[] {
  if (kind === 'rr-v1') {
    const words = tiebreakWords(LEGACY_TIEBREAK_RULE, allowDraws, 'round_robin');
    const descriptions = [
      (allowDraws ? TERMS.points : TERMS.wins).description,
      TERMS.pd.description,
      TERMS.pf.description,
      `${SWISS_CRITERION_HINTS.h2h}。`,
    ];
    return words.map((full, index) => ({ full, description: descriptions[index] }));
  }

  const swiss = parseSwissRule(rule);
  const criteria = swiss?.criteria ?? LEGACY_SWISS_RANK_CRITERIA;
  return [
    TERMS.wins,
    ...criteria.map((code) => ({
      full: SWISS_CRITERION_LABELS[code],
      description: `${SWISS_CRITERION_HINTS[code]}。`,
    })),
    ...(swiss && usesOpponents(swiss) ? [{ full: TERMS.bye.full, description: `${swissByeWords(swiss)}。` }] : []),
  ];
}

export function TiebreakOrderHelp({ kind, active, legacy, allowDraws = false, open, onOpenChange }: {
  kind: OrderKind;
  active?: TiebreakOrderRule;
  legacy?: TiebreakRule;
  allowDraws?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const terms = legacy ? legacyTerms(kind, legacy, allowDraws) : orderTerms(kind, active);
  return (
    <div className={styles.help}>
      <HelpPopover label="比序說明" open={open} onOpenChange={onOpenChange}>
        <dl className={styles.terms}>
          {terms.map(({ full, description }) => (
            <div key={full}><dt>{full}：</dt><dd>{description}</dd></div>
          ))}
        </dl>
      </HelpPopover>
    </div>
  );
}
