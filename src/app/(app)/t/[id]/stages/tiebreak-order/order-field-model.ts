import {
  TIEBREAK_PRESETS,
  type TiebreakOrderRule,
  type TiebreakPresetId,
} from '@/lib/engine/tiebreak-order';
import { NEW_SWISS_TIEBREAK_RULE, parseSwissRule, templateOf } from '@/lib/engine/swiss-ranking';
import type { TiebreakRule, TieResolutionMethod } from '@/lib/engine/tiebreak';
import {
  SWISS_TEMPLATE_OPTIONS,
  renamedTiebreakPresetLabel,
} from '@/lib/stages/ranking-text';

export type OrderKind = TiebreakOrderRule['kind'];

export const ORDER_FIELD_LABELS = {
  'rr-v1': '組內比序',
  'swiss-v3': '瑞士制比序',
} as const;

const PRESET_IDS = Object.keys(TIEBREAK_PRESETS) as TiebreakPresetId[];

export function presetName(id: TiebreakPresetId): string {
  return id === 'wc' ? '世錦賽比序' : TIEBREAK_PRESETS[id].name;
}

export function presetOptions(kind: OrderKind) {
  return PRESET_IDS.filter((id) => TIEBREAK_PRESETS[id].kind === kind)
    .map((id) => ({ value: id, label: presetName(id) }));
}

export function presetRule(id: TiebreakPresetId, end: TieResolutionMethod): TiebreakOrderRule {
  return { ...TIEBREAK_PRESETS[id], end };
}

export function defaultOrder(kind: OrderKind): TiebreakOrderRule {
  return presetRule(kind === 'rr-v1' ? 'rel-ratio' : 'wc', 'playoff');
}

export function renamedPreset(rule: TiebreakRule): TiebreakPresetId | undefined {
  const name = renamedTiebreakPresetLabel(rule);
  return name ? PRESET_IDS.find((id) => TIEBREAK_PRESETS[id].name === name) : undefined;
}

export function legacyLabel(rule: TiebreakRule): string {
  if (rule === NEW_SWISS_TIEBREAK_RULE) return '世錦賽比序（舊輪空算法）';
  const swiss = parseSwissRule(rule);
  if (!swiss) return '分差制（舊規則）';
  const template = swiss.version === 2 ? 'custom' : templateOf(rule);
  const name = SWISS_TEMPLATE_OPTIONS.find(({ id }) => id === template)?.label.replace('（建議）', '') ?? '自訂';
  return `${name}（舊規則）`;
}

export function fromPresetText(id: TiebreakPresetId): string {
  return `從「${presetName(id)}」修改`;
}
