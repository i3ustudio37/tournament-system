/**
 * 主辦端的 `RulesSourceInput`（#14 計畫 §3.2）：從主辦方自己讀到的賽事、比賽日、
 * 組別、階段與隊伍組出，交給和公開端同一個 `deriveAutoBlocks`。
 *
 * Pure。和公開端不同的地方只有：每個組別帶自己的隊數（頒獎名額「本組 8 隊，取前 2 名」），
 * 而且不因章節隱藏而拿掉任何資料（編輯頁要讓主辦方看到隱藏章節的帶入內容）。
 */

import { divisionDayWindows, type EventSchedule } from '@/lib/divisions/types';
import type { StageRecord } from '@/lib/stages/types';
import type { TournamentUnits } from '@/lib/tournaments/units';

import type { AwardTier } from './awards';
import type { RulesDivisionInput, RulesSourceInput } from './derive';
import type { RegistrationInput } from './validate';

export const EMPTY_REGISTRATION: RegistrationInput = { deadline: null, url: null, contacts: [], entryFee: null };

export function buildOrganizerRulesSource(input: {
  tournament: { name: string; venue: string | null; units: TournamentUnits };
  schedule: EventSchedule;
  stages: readonly StageRecord[];
  teams: readonly { divisionId: string }[];
  /** `null` when the tournament has no rules row yet. */
  registration: RegistrationInput | null;
  awardRule: AwardTier[] | null;
}): RulesSourceInput {
  const { schedule } = input;
  const divisions: RulesDivisionInput[] = [...schedule.divisions]
    .sort((a, b) => a.divisionOrder - b.divisionOrder)
    .map((division) => {
      const details = division.details;
      const min = details?.targetDistanceMin ?? null;
      const max = details?.targetDistanceMax ?? null;

      return {
        order: division.divisionOrder,
        name: division.name,
        teamCap: details?.teamCap ?? null,
        playFormat: details?.playFormat ?? null,
        playFormatCustom: details?.playFormat === 'custom' ? details.playFormatCustom : null,
        targetDistance: min !== null && max !== null ? { min, max } : null,
        days: division.dayIndexes.flatMap((index) => {
          const day = schedule.days[index];

          if (day === undefined) return [];

          return [
            {
              date: day.date,
              windows: divisionDayWindows(day, division)
                .filter((window) => window.startMinute < window.endMinute)
                .map((window) => ({ start: window.startMinute, end: window.endMinute })),
            },
          ];
        }),
        stages: input.stages
          .filter((stage) => stage.divisionId === division.id)
          .map((stage) => ({
            id: stage.id,
            divisionId: stage.divisionId,
            stageOrder: stage.stageOrder,
            name: stage.name,
            format: stage.format,
            config: stage.config,
          })),
        teamCount: input.teams.filter((team) => team.divisionId === division.id).length,
      };
    });

  return {
    tournament: {
      name: input.tournament.name,
      venue: input.tournament.venue,
      units: input.tournament.units,
    },
    registration: input.registration ?? EMPTY_REGISTRATION,
    awardRule: input.awardRule,
    eventDays: schedule.days.map((day) => ({ date: day.date, startMinute: day.startMinute, endMinute: day.endMinute })),
    divisions,
  };
}
