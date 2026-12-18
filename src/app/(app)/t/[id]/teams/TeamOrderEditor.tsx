'use client';

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { SortableChapterRow } from '@/ds';
import { dropTargetIndex, keyboardMoveTarget } from '@/lib/rules/editor-draft';
import { moveTeam } from '@/lib/teams/roster-order';
import type { EditableTeam } from './TeamDialog';
import styles from './TeamOrderEditor.module.css';

type Drag = { id: string; pointerId: number; over: string | null };

export function TeamOrderEditor({
  order,
  onChange,
  disabled,
}: {
  order: readonly EditableTeam[];
  onChange: (order: EditableTeam[]) => void;
  disabled: boolean;
}) {
  const list = useRef<HTMLOListElement>(null);
  const focusId = useRef<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announcement, setAnnouncement] = useState('');

  useLayoutEffect(() => {
    if (focusId.current === null) return;
    const row = Array.from(list.current?.children ?? [])
      .find((element) => element.getAttribute('data-team-id') === focusId.current);
    row?.querySelector<HTMLButtonElement>('button')?.focus();
    focusId.current = null;
  }, [order]);

  function move(from: number, to: number) {
    const team = order[from];
    focusId.current = team.id;
    onChange(moveTeam(order, from, to));
    setAnnouncement(`${team.name} 移到第 ${to + 1} 位`);
  }

  function onHandleKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (disabled || drag !== null) return;
    const target = keyboardMoveTarget(event.key, index, order.length);
    if (target !== null) move(index, target);
  }

  function rowUnder(event: PointerEvent<HTMLButtonElement>): string | null {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-team-id]');
    return row && row.parentElement === list.current ? row.dataset.teamId ?? null : null;
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>, id: string) {
    if (disabled || event.button !== 0 || drag !== null) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events cannot be captured.
    }
    setDrag({ id, pointerId: event.pointerId, over: null });
  }

  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (disabled || drag === null || drag.pointerId !== event.pointerId) return;
    if (event.clientY < 60) window.scrollBy(0, -20);
    else if (event.clientY > window.innerHeight - 60) window.scrollBy(0, 20);

    const id = rowUnder(event);
    const over = id === drag.id ? null : id;
    if (over !== drag.over) setDrag({ ...drag, over });
  }

  function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
    if (drag === null || drag.pointerId !== event.pointerId) return;
    setDrag(null);
    if (disabled) return;

    const over = rowUnder(event);
    const from = order.findIndex((team) => team.id === drag.id);
    const target = dropTargetIndex(from, order.findIndex((team) => team.id === over), order.length);
    if (target !== null) move(from, target);
  }

  function onPointerCancel(event: PointerEvent<HTMLButtonElement>) {
    if (drag?.pointerId === event.pointerId) setDrag(null);
  }

  const dragIndex = order.findIndex((team) => team.id === drag?.id);

  return (
    <>
      <ol ref={list} className={styles.list} role="list">
        {order.map((team, index) => (
          <SortableChapterRow
            key={team.id}
            data-team-id={team.id}
            title={`${index + 1}. ${team.name}`}
            note={team.org?.trim()}
            dragging={team.id === drag?.id}
            insertPosition={team.id === drag?.over ? (index < dragIndex ? 'before' : 'after') : null}
            disabled={disabled}
            handleProps={{
              'aria-label': `調整「${team.name}」順序，可用上下方向鍵移動`,
              onKeyDown: (event) => onHandleKey(event, index),
              onPointerDown: (event) => onPointerDown(event, team.id),
              onPointerMove,
              onPointerUp,
              onPointerCancel,
              onLostPointerCapture: onPointerCancel,
            }}
          />
        ))}
      </ol>
      <span role="status" className={styles.srOnly}>{announcement}</span>
    </>
  );
}
