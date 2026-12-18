import type { TournamentSummary } from './queries';

export type TournamentStatus = 'ongoing' | 'upcoming' | 'ended';
export type TournamentFilter = TournamentStatus | 'all';
type EventDates = Pick<TournamentSummary, 'eventDate' | 'eventEndDate'>;
const STATUS_ORDER: TournamentStatus[] = ['ongoing', 'upcoming', 'ended'];

export function taipeiToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export function tournamentStatus(tournament: EventDates, today: string): TournamentStatus {
  if (!tournament.eventDate || today < tournament.eventDate) return 'upcoming';
  return today > (tournament.eventEndDate ?? tournament.eventDate) ? 'ended' : 'ongoing';
}

export function defaultTournamentFilter(tournaments: EventDates[], today: string): TournamentStatus {
  return tournaments.some((item) => tournamentStatus(item, today) === 'ongoing') ? 'ongoing' : 'upcoming';
}

export function filterTournaments<T extends EventDates>(tournaments: T[], filter: TournamentFilter, today: string): T[] {
  return tournaments.filter((item) => filter === 'all' || tournamentStatus(item, today) === filter)
    .sort((left, right) => {
      const status = tournamentStatus(left, today);
      const segment = STATUS_ORDER.indexOf(status) - STATUS_ORDER.indexOf(tournamentStatus(right, today));
      if (segment !== 0) return segment;
      if (status === 'ended') return (right.eventEndDate ?? right.eventDate)!.localeCompare((left.eventEndDate ?? left.eventDate)!);
      return (left.eventDate ?? '9999-12-31').localeCompare(right.eventDate ?? '9999-12-31');
    });
}
