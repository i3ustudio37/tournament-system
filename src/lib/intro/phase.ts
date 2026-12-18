import type { IntroPhase } from './model';

/** Calendar-minute boundaries shared with the SQL state contract. */
export function registrationPhase(opensAt: string | null, closesAt: string | null, immediately: boolean, now: number): IntroPhase {
  if (closesAt === null || (opensAt === null && !immediately)) return 'none';
  if (opensAt !== null && now < Date.parse(opensAt)) return 'upcoming';
  return now < Date.parse(closesAt) + 60_000 ? 'open' : 'closed';
}
