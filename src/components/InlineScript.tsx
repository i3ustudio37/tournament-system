'use client';

/**
 * Inline script that runs once during HTML parsing (hard navigation) and is
 * inert when React renders it in the browser. Rendering a live `<script>` on
 * the client makes React warn, and the script would not run anyway; see
 * node_modules/next/dist/docs/01-app/02-guides/preventing-flash-before-hydration.md.
 */
export function InlineScript({ id, html }: { id?: string; html: string }) {
  return (
    <script
      id={id}
      type={typeof window === 'undefined' ? 'text/javascript' : 'text/plain'}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
