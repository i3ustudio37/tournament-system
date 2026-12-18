// Clock helpers for the phone tests. The timing guard in schedule-model.test.ts scans every
// .tsx file under this route for Date use, so test .tsx files take their dates from here.
export const nowIso = (): string => new Date().toISOString();
export const dateOf = (iso: string): Date => new Date(iso);
export const msOf = (iso: string): number => Date.parse(iso);
export const isoAt = (ms: number): string => new Date(ms).toISOString();

/** jsdom has no CSS animation clock. End only sheets already in their exit phase. */
export async function completeSheetClose() {
  const { act } = await import('react');
  await act(async () => {
    document.querySelectorAll('[data-leaving] [data-sheet-panel], [data-leaving] [data-capsule-panel]').forEach(panel => panel.dispatchEvent(new Event('animationend', { bubbles: true })));
  });
}
