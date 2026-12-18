import type { ComponentProps } from 'react';
import type { Badge } from '@/ds';

export interface StatusDefinition {
  label: string;
  /** Lucide kebab-case name, accepted by the design system's Icon. */
  icon: string;
  tone: NonNullable<ComponentProps<typeof Badge>['tone']>;
  live?: boolean;
}

/** Match and workflow labels from the approved v2 design. */
export const ST = {
  sched: { label: '待賽', icon: 'clock', tone: 'neutral' },
  live: { label: '進行中', icon: 'radio', tone: 'accent', live: true },
  done: { label: '已完賽', icon: 'check', tone: 'success' },
  wait: { label: '等待', icon: 'hourglass', tone: 'warning' },
  bye: { label: '輪空', icon: 'skip-forward', tone: 'neutral' },
  nop: { label: '不用打', icon: 'ban', tone: 'neutral' },
  hold: { label: '保留時段', icon: 'calendar-clock', tone: 'info' },
  est: { label: '估算時間', icon: 'timer', tone: 'info' },
  early: { label: '提早開賽', icon: 'fast-forward', tone: 'info' },
  late: { label: '延遲開賽', icon: 'clock-alert', tone: 'warning' },
  overdue: { label: '已過預定時間', icon: 'alarm-clock', tone: 'warning' },
  cond: { label: '條件場次', icon: 'git-branch', tone: 'info' },
  conflict: { label: '衝突', icon: 'triangle-alert', tone: 'danger' },
  adj: { label: '已調整', icon: 'shuffle', tone: 'info' },
  unpub: { label: '未發布', icon: 'eye-off', tone: 'neutral' },
  prov: { label: '暫定', icon: 'hourglass', tone: 'warning' },
  final: { label: '已完成', icon: 'check', tone: 'success' },
  auto: { label: '自動晉級', icon: 'check', tone: 'success' },
  pick: { label: '待選晉級', icon: 'list-checks', tone: 'warning' },
  tbd: { label: '待定', icon: 'hourglass', tone: 'neutral' },
  out: { label: '未晉級', icon: 'minus', tone: 'neutral' },
  advanced: { label: '已晉級', icon: 'arrow-right', tone: 'success' },
  todo: { label: '待完成', icon: 'circle', tone: 'neutral' },
  ok: { label: '已完成', icon: 'check', tone: 'success' },
  fail: { label: '未通過', icon: 'circle-x', tone: 'danger' },
  pass: { label: '通過', icon: 'check', tone: 'success' },
  warnS: { label: '警告', icon: 'triangle-alert', tone: 'warning' },
  locked: { label: '設定已鎖定', icon: 'lock', tone: 'neutral' },
  undrawn: { label: '尚未抽籤', icon: 'circle-dashed', tone: 'neutral' },
  waitSw: { label: '等待前一輪結果', icon: 'hourglass', tone: 'warning' },
  unassigned: { label: '未分配', icon: 'circle-alert', tone: 'warning' },
} as const satisfies Record<string, StatusDefinition>;

/** Tournament lifecycle; cancellation returns to draft rather than a badge. */
export const LC = {
  draft: { label: '草稿', icon: 'pencil', tone: 'neutral' },
  gen: { label: '已產生賽程', icon: 'calendar-check', tone: 'info' },
  pub: { label: '已發布', icon: 'globe', tone: 'success' },
  live: { label: '比賽進行中', icon: 'radio', tone: 'accent', live: true },
  done: { label: '已完成', icon: 'flag', tone: 'neutral' },
} as const satisfies Record<string, StatusDefinition>;

export type StatusKey = keyof typeof ST;
/** Namespace the overlapping live/done keys so their labels stay distinct. */
export type LifecycleKey = `lifecycle.${keyof typeof LC}`;

export const STATUS = {
  ...ST,
  'lifecycle.draft': LC.draft,
  'lifecycle.gen': LC.gen,
  'lifecycle.pub': LC.pub,
  'lifecycle.live': LC.live,
  'lifecycle.done': LC.done,
} as const satisfies Record<StatusKey | LifecycleKey, StatusDefinition>;
