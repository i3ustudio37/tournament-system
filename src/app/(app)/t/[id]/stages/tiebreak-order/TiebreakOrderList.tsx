'use client';

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { SegmentedControl, SortableChapterRow } from '@/ds';
import type { TieResolutionMethod } from '@/lib/engine/tiebreak';
import { moveItem, keyboardMoveTarget } from '@/lib/rules/editor-draft';
import { TIEBREAK_ORDER_TERMS as TERMS } from '@/lib/stages/ranking-text';
import type { OrderTerm } from './TiebreakOrderHelp';
import styles from './tiebreak-order.module.css';

type Drag<Code> = {
  code: Code;
  pointerId: number;
  target: number | null;
  top: number;
  offset: number;
};

const END_OPTIONS = [
  { value: 'playoff', label: TERMS.playoff.full },
  { value: 'lot', label: TERMS.lot.full },
];

export function TiebreakOrderList<Code extends string>({
  primary, codes, terms, criteria, end, onCriteriaChange, onEndChange,
}: {
  primary: OrderTerm;
  codes: readonly Code[];
  terms: Readonly<Record<Code, OrderTerm>>;
  criteria: readonly Code[];
  end: TieResolutionMethod;
  onCriteriaChange: (criteria: Code[]) => void;
  onEndChange: (end: TieResolutionMethod) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const focusRequest = useRef<{ code: Code; control: 'handle' | 'switch' } | null>(null);
  const [drag, setDrag] = useState<Drag<Code> | null>(null);
  const rows = [...criteria, ...codes.filter((code) => !criteria.includes(code))];

  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    const selector = request.control === 'handle' ? '[data-order-handle]' : '[role="switch"]';
    list.current?.querySelector<HTMLButtonElement>(`[data-order-row="${request.code}"] ${selector}`)?.focus();
    focusRequest.current = null;
  }, [criteria]);

  function move(code: Code, to: number) {
    const from = criteria.indexOf(code);
    focusRequest.current = { code, control: 'handle' };
    if (from === -1) {
      const next = [...criteria];
      next.splice(to, 0, code);
      onCriteriaChange(next);
    } else {
      onCriteriaChange(moveItem(criteria, from, to));
    }
  }

  function onHandleKey(event: KeyboardEvent<HTMLButtonElement>, code: Code) {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = criteria.indexOf(code);
    const target = index >= 0
      ? keyboardMoveTarget(event.key, index, criteria.length)
      : event.key === 'ArrowUp' ? criteria.length : event.key === 'Home' ? 0 : null;
    if (target !== null) move(code, target);
  }

  function dropIndex(event: PointerEvent<HTMLButtonElement>, code: Code): number | null {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-order-row]');
    if (!row || row.parentElement !== list.current) return null;
    const index = criteria.findIndex((item) => item === row.dataset.orderRow);
    if (index >= 0) return criteria[index] === code ? null : index;
    // This drop zone also lets an unused item become the first item after the fixed criterion.
    return row.dataset.orderRow === 'primary' && !criteria.includes(code) ? 0 : null;
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>, code: Code) {
    if (event.button !== 0 || drag) return;
    const row = event.currentTarget.closest('li');
    if (!row || !list.current) return;
    const top = row.getBoundingClientRect().top;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointers cannot be captured.
    }
    setDrag({
      code, pointerId: event.pointerId, target: null,
      top: top - list.current.getBoundingClientRect().top,
      offset: event.clientY - top,
    });
  }

  function updateDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!drag || event.pointerId !== drag.pointerId || !list.current) return;
    setDrag({
      ...drag,
      target: dropIndex(event, drag.code),
      top: event.clientY - list.current.getBoundingClientRect().top - drag.offset,
    });
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const target = dropIndex(event, drag.code);
    setDrag(null);
    if (target !== null) move(drag.code, target);
  }

  function cancelDrag(event: PointerEvent<HTMLButtonElement>) {
    setDrag((current) => current?.pointerId === event.pointerId ? null : current);
  }

  function rowText(code: Code) {
    const term = terms[code];
    const note = code === 'ow' || code === 'oow' ? term.short : undefined;
    return {
      title: note ? term.full.replace(`（${note}）`, '') : term.full,
      note,
      description: term.description.replace(/。$/, ''),
    };
  }

  const dragFrom = drag === null ? -1 : criteria.indexOf(drag.code);
  return (
    <ol ref={list} className={styles.orderList}>
      <SortableChapterRow
        variant="tiebreak" locked number={1} title={primary.full} description="固定第一項"
        insertPosition={drag?.target === 0 && dragFrom === -1 ? 'after' : null}
        data-order-row="primary"
      />
      {rows.map((code, index) => {
        const unused = index >= criteria.length;
        return (
          <SortableChapterRow
            key={code}
            {...rowText(code)}
            variant="tiebreak"
            number={unused ? undefined : index + 2}
            hidden={unused}
            dragging={drag?.code === code}
            insertPosition={drag?.target === index && !(index === 0 && dragFrom === -1)
              ? (dragFrom === -1 || dragFrom > index ? 'before' : 'after')
              : null}
            data-order-row={code}
            eyeLabel={`比較這一項：${terms[code].full}`}
            onToggleHidden={() => {
              focusRequest.current = { code, control: 'switch' };
              onCriteriaChange(unused ? [...criteria, code] : criteria.filter((item) => item !== code));
            }}
            handleProps={{
              'aria-label': `調整「${terms[code].full}」順序，可用上下方向鍵移動`,
              'data-order-handle': code,
              onKeyDown: (event) => onHandleKey(event, code),
              onPointerDown: (event) => startDrag(event, code),
              onPointerMove: updateDrag,
              onPointerUp: finishDrag,
              onPointerCancel: cancelDrag,
              onLostPointerCapture: cancelDrag,
            }}
          />
        );
      })}
      <SortableChapterRow
        variant="tiebreak"
        locked
        number={criteria.length + 2}
        title={
          <SegmentedControl
            aria-label="全部比完仍同分時"
            role="group"
            size="sm"
            tone="ink"
            value={end}
            options={END_OPTIONS}
            onChange={(value) => {
              if (value === 'playoff' || value === 'lot') onEndChange(value);
            }}
          />
        }
        description={TERMS[end].description.replace(/。$/, '')}
        data-order-ending
      />
      {drag && (
        <SortableChapterRow
          {...rowText(drag.code)}
          variant="tiebreak"
          hidden={dragFrom === -1}
          className={styles.dragPreview}
          style={{ top: drag.top }}
          onToggleHidden={() => {}}
          aria-hidden="true"
          inert
        />
      )}
    </ol>
  );
}
