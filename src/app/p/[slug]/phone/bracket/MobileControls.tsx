'use client';

import { useCallback, useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { isFollowedMatch } from '@participant/model/schedule-filter';
import type { StageChart } from '@participant/model/bracket';
import { BigCapsule, CapsuleButton, ControlRow, useCapsuleOwner, type CapsuleRow } from '../Capsules';
import styles from './bracket.module.css';

export interface BracketControls {
  groups?: CapsuleRow;
  segment?: ReactNode;
  /** 淘汰樹由捲動容器留白；循環賽保留原控制列以避開卡片按鈕。 */
  reserve?: boolean;
}

/** 手機與寬版共用控制；選擇仍交回既有的階段／分組 state，浮動時保留原控制列高度。 */
export function MobileControls({ charts, chart, onStageChange, groups, segment, reserve = true, floating = false, wide = false, followed }: BracketControls & {
  charts: StageChart[];
  chart: StageChart;
  onStageChange: (key: string) => void;
  floating?: boolean;
  wide?: boolean; followed?: ReadonlySet<string>;
}) {
  const owner = useCapsuleOwner();
  const [localOpen, setOpen] = useState(false);
  const open = owner?.open ?? localOpen;
  const [openedFloating, setOpenedFloating] = useState(false);
  // PhoneChrome 在疊層開啟時暫停收合；面板仍維持開啟當下的位置。
  const controlsFloating = open ? openedFloating : floating;
  const close = useCallback(() => setOpen(false), []);
  const id = useId();
  const selected = groups?.options.find((group) => group.value === groups.value);
  const stageMarked = wide && followed && (chart.kind === 'round_robin' ? chart.groups.some((group) => group.teams.some((team) => followed.has(team.teamId)))
    : (chart.kind === 'elimination' ? chart.sections.flatMap((section) => section.rounds) : chart.rounds).some((round) => round.matches.some(({ row }) => isFollowedMatch(row, followed))));
  const showCapsule = wide || charts.length > 1 || !!groups?.options.length;
  const label = [chart.title, selected?.label].filter(Boolean).join('・');
  const rows: CapsuleRow[] = [{
    key: 'stage', label: '階段', arrows: true, value: chart.key,
    options: charts.map((item) => ({ value: item.key, label: item.title })), onChange: onStageChange,
  }];
  if (groups && groups.options.length > 1) rows.push(groups);
  const config = { id, title: label, rows, width: wide ? 520 : undefined, anchor: wide ? 'right' as const : undefined };
  useLayoutEffect(() => { if (owner?.open) owner.sync(config); });

  return <>
    <div className={styles.mobileControls} data-bracket-controls data-wide={wide || undefined} data-floating={controlsFloating || undefined} data-reserve={reserve}>
      <div className={styles.mobileControlPosition} data-floating={controlsFloating || undefined} inert={open} style={open ? { visibility: 'hidden' } : undefined}>
        <ControlRow floating={controlsFloating}>
          {segment}
          {showCapsule && <CapsuleButton label={label} dot={selected?.dot ?? stageMarked} expanded={open} controls={id}
            accessibilityLabel="選擇賽程圖" onClick={() => { setOpenedFloating(floating); if (owner) owner.show(config); else setOpen(true); }} />}

        </ControlRow>
        <div className={styles.pageSlot} data-chart-page-slot aria-hidden="false" />
      </div>
    </div>
    {open && !owner && <div className={styles.mobileOverlay} data-floating={controlsFloating || undefined}>
      <BigCapsule id={id} open title={label} rows={rows} onClose={close} width={wide ? 520 : undefined} anchor={wide ? 'right' : undefined} />
    </div>}
  </>;
}
