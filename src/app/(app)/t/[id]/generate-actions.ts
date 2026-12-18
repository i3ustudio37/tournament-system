'use server';

/**
 * 產生賽程頁的「分析原因與調整方式」。
 *
 * 唯讀：只讀賽事資料、在記憶體裡試排，不寫入任何東西。只有使用者按下「分析原因
 * 與調整方式」或「重新分析」才會呼叫；頁面載入時不會自動計算，因為每個候選調整都
 * 要把整場賽事重新試排一次。
 */

import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { parseDivisionId } from '@/lib/divisions/routing';
import { planTrial } from '@/lib/stages/generate-readiness';
import { adviseScheduleFit, type ScheduleAnalysis } from '@/lib/stages/schedule-advice';
import { listCurrentDrawSnapshots } from '@/lib/stages/repository';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';

export interface AnalyzeScheduleState {
  error: string | null;
  /** When the analysis ran; the panel keys its display on it. */
  ranAt: number | null;
  analysis: ScheduleAnalysis | null;
}

const NOT_FOUND = '找不到這場賽事，或賽事已刪除。';
const GENERIC = '無法分析，請稍後再試。';

export async function analyzeScheduleFit(
  _previous: AnalyzeScheduleState,
  formData: FormData,
): Promise<AnalyzeScheduleState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const divisionId = parseDivisionId(formData.get('divisionId'));
  if (tournamentId === null || divisionId === null) return { error: NOT_FOUND, ranAt: null, analysis: null };

  try {
    const snapshot = await loadTournamentRenderSnapshot(tournamentId, user.id);
    if (snapshot === null) return { error: NOT_FOUND, ranAt: null, analysis: null };
    const { schedule, teams, stages, matches } = snapshot;
    if (!schedule.divisions.some((division) => division.id === divisionId)) {
      return { error: NOT_FOUND, ranAt: null, analysis: null };
    }

    const drawSnapshots = await listCurrentDrawSnapshots(tournamentId);
    const plan = planTrial({ schedule, teams, stages, drawSnapshots, matches });
    if (!plan.candidates.some((entry) => entry.division.id === divisionId)) {
      return {
        error: plan.statuses.get(divisionId)?.state === 'generated'
          ? '這一組已經產生賽程，不需要分析；要調整請改用「全部重新產生」。'
          : '這一組尚未準備好，請先補齊隊伍、賽制、比賽日與場地。',
        ranAt: null,
        analysis: null,
      };
    }

    const analysis = adviseScheduleFit({
      resources: { days: schedule.days, courts: schedule.courts, courtSharing: schedule.courtSharing },
      divisions: plan.candidates,
      drawSnapshots,
      retainedMatches: plan.retained,
      divisionId,
    });
    return { error: null, ranAt: Date.now(), analysis };
  } catch {
    return { error: GENERIC, ranAt: null, analysis: null };
  }
}
