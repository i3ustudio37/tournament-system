import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const scheduleGrid = readFileSync(
  new URL('../../components/ScheduleGrid.tsx', import.meta.url),
  'utf8',
);
const gridStyles = readFileSync(
  new URL('../../components/ScheduleGrid.module.css', import.meta.url),
  'utf8',
);

describe('schedule grid layout contract', () => {
  it('owns no duplicate LABEL or META style constants', () => {
    expect(scheduleGrid).not.toMatch(/const (?:LABEL|META)\b/);
  });

  it('gives times display/tabular treatment and labels estimates separately', () => {
    expect(scheduleGrid).toContain("row.label.startsWith('約 ')");
    expect(scheduleGrid).toContain('估算');
    expect(gridStyles).toMatch(/\.time\s*\{[^}]*var\(--font-display\)/);
    expect(gridStyles).toMatch(/\.time\s*\{[^}]*tabular-nums/);
  });
});
