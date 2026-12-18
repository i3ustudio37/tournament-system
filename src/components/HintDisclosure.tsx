import type { ReactNode } from 'react';

/**
 * A small「？」that opens a longer explanation. Keeps the grey hint beside a field
 * to one line; the detail stays one click away (#194). Native `details`, so it
 * works without script and keyboard users get it for free.
 */
export function HintDisclosure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details style={{ position: 'relative', display: 'inline-block' }}>
      <summary
        aria-label={label}
        style={{
          display: 'inline-grid',
          placeItems: 'center',
          width: 'var(--space-5)',
          height: 'var(--space-5)',
          border: 'var(--border-w) solid var(--border-strong)',
          borderRadius: 'var(--radius-pill)',
          color: 'var(--text-muted)',
          font: 'var(--fw-bold) var(--fs-3xs) / 1 var(--font-mono)',
          cursor: 'pointer',
          listStyle: 'none',
        }}
      >
        ？
      </summary>
      <div
        style={{
          position: 'absolute',
          zIndex: 10,
          top: 'calc(100% + var(--space-1))',
          left: 0,
          width: 'min(20rem, 80vw)',
          padding: 'var(--space-3)',
          border: 'var(--border-w) solid var(--border)',
          borderRadius: 'var(--radius-md)',
          background: 'var(--surface)',
          boxShadow: 'var(--shadow-sm)',
          color: 'var(--text)',
          font: 'var(--fw-regular) var(--fs-xs) / var(--lh-normal) var(--font-sans)',
        }}
      >
        {children}
      </div>
    </details>
  );
}
