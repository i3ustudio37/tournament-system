'use client';

import {
  createContext, useContext, useLayoutEffect, useRef, useState,
  type CSSProperties, type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';

export const printPaper = {
  portrait: { width: 210, height: 280, paperHeight: 297, canvasWidth: 794, canvasHeight: 1058 },
  landscape: { width: 297, height: 192, paperHeight: 210, canvasWidth: 1123, canvasHeight: 726 },
} as const;

export type PrintOrientation = keyof typeof printPaper;

/** Read layout and return the state updates to commit once all reads finish. */
type Measure = () => (() => void) | undefined;
const MeasurementContext = createContext<Set<Measure> | null>(null);
export const NamedPrintPages = createContext(false);

export function usePrintMeasurement(measure: Measure) {
  const measurements = useContext(MeasurementContext);
  useLayoutEffect(() => {
    if (!measurements) return;
    measurements.add(measure);
    return () => { measurements.delete(measure); };
  }, [measurements, measure]);
}

/** A measurable copy of the content, even while the print root is hidden. */
export function PrintMeasurement({ children }: { children: ReactNode }) {
  return <div aria-hidden="true" style={{
    position: 'fixed', top: 0, right: '100vw', visibility: 'hidden', pointerEvents: 'none',
    width: 'calc(var(--print-paper-width) - 2 * var(--space-12))',
    font: 'var(--fs-md)/var(--lh-normal) var(--font-sans)',
  }}>{children}</div>;
}

function stampPages(root: HTMLElement) {
  const pages = Array.from(root.querySelectorAll<HTMLElement>('[data-print-page]'));
  for (const [index, page] of pages.entries()) {
    page.toggleAttribute('data-print-continuation', index > 0);
    page.toggleAttribute('data-print-page-break', index < pages.length - 1);
    const range = page.querySelector<HTMLElement>('[data-print-range]');
    if (range) range.hidden = pages.length === 1;
  }
}

export function PrintDocument({ orientation = 'portrait', measure, children }: {
  orientation?: PrintOrientation;
  /** Render measurement content here, outside the hidden print root. */
  measure?: ReactNode;
  children?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [measurements] = useState(() => new Set<Measure>());
  const namedPages = useContext(NamedPrintPages);
  const paper = printPaper[orientation];

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;

    const prepare = () => {
      const commits = Array.from(measurements, read => read());
      if (commits.some(Boolean)) {
        flushSync(() => commits.forEach(commit => commit?.()));
      }
      stampPages(element);
    };

    let mounted = true;
    stampPages(element);
    window.addEventListener('beforeprint', prepare);
    void document.fonts?.ready.then(() => {
      if (mounted && measurements.size > 0) prepare();
    });
    return () => {
      mounted = false;
      window.removeEventListener('beforeprint', prepare);
    };
  }, [measurements, orientation]);

  return (
    <MeasurementContext.Provider value={measurements}>
      <div style={{
        display: 'contents',
        '--print-paper-width': `${paper.width}mm`,
        '--print-paper-height': `${paper.height}mm`,
        '--print-canvas-width': `${paper.canvasWidth}px`,
        '--print-canvas-height': `${paper.canvasHeight}px`,
      } as CSSProperties}>
        {!namedPages && <style media="print">{`@page { margin: 0; size: ${paper.width}mm ${paper.paperHeight}mm; @bottom-right { content: none; } }`}</style>}
        {measure && <PrintMeasurement>{measure}</PrintMeasurement>}
        <div ref={root} className="print-only" data-print-document="" data-print-orientation={namedPages ? orientation : undefined}>{children}</div>
      </div>
    </MeasurementContext.Provider>
  );
}
