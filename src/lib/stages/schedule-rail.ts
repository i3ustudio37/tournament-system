import { shortDate } from '@/lib/divisions/board';
import { formatDuration } from './generate-readiness';
import { pointText, scheduleRange, type ScheduleDivision, type ScheduleOverview } from './schedule-overview';

type Tone = 'ok' | 'warn' | 'muted';

export interface ScheduleRailRow {
  done: boolean;
  count: number;
  range: string | null;
  status: string;
  tone: Tone;
}

export function scheduleDivisionRail(division: ScheduleDivision, days: ScheduleOverview['days']): ScheduleRailRow {
  const done = division.generation.state === 'generated';
  const generation = done ? '已產生' : '尚未產生';
  const over = division.overflow;
  const status = division.fit === 'unplaced'
    ? over ? `排不進 · ${shortDate(over.date)} 超出 ${formatDuration(over.minutes)}` : `排不進 · ${division.unplaced} 場`
    : division.fit === 'fits' ? `排得進 · ${generation}` : generation;
  return {
    done, count: division.matchCount, range: scheduleRange(division.start, division.end, days), status,
    tone: division.fit === 'unplaced' ? 'warn' : division.fit === 'fits' || done ? 'ok' : 'muted',
  };
}

export function scheduleAllRail(overview: ScheduleOverview): ScheduleRailRow {
  const { divisions, latestEnd, days } = overview;
  const generated = divisions.filter(division => division.generation.state === 'generated').length;
  const done = generated > 0 && generated === divisions.length;
  const unplaced = divisions.find(division => division.fit === 'unplaced');
  const latest = latestEnd ? ` · 最晚 ${pointText(latestEnd, days)}` : '';
  const status = unplaced
    ? `排不進 · ${unplaced.name} ${unplaced.overflow ? `超出 ${formatDuration(unplaced.overflow.minutes)}` : `${unplaced.unplaced} 場`}`
    : done ? `已產生${latest}`
    : generated > 0 ? `已產生 ${generated}／${divisions.length} 組`
    : divisions.length > 0 && divisions.every(division => division.fit === 'fits') ? `排得進${latest}` : '尚未產生';
  return {
    done, count: overview.matchCount, range: null, status,
    tone: unplaced ? 'warn' : (generated === 0 || done) && divisions.length > 0
      && divisions.every(division => division.fit === 'fits') ? 'ok' : 'muted',
  };
}
