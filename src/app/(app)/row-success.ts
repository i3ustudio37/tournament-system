import feedback from './feedback.module.css';

/** Use the containing schedule row in each existing view; no wrapper changes. */
export function highlightSavedRow(control: HTMLElement | null) {
  const row = control?.closest<HTMLElement>('.schedule-cell, [data-status], tr');
  if (!row) return;
  row.classList.remove(feedback.rowSuccess);
  void row.offsetWidth;
  row.classList.add(feedback.rowSuccess);
  row.addEventListener('animationend', () => row.classList.remove(feedback.rowSuccess), { once: true });
}
