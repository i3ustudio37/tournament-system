import { useCallback, useMemo, useState } from 'react';
import type { PublicTournamentV1 } from '@contract/v1';
import { findFollowedTournament, FOLLOW_MESSAGES, followTeam, unfollowTeam } from '@/lib/public/follows';
import { trustedFollowedTeamIds } from '@/lib/public/my-team';
import { updateFollows, useFollows } from '../../follow-store';

/**
 * 隊伍追蹤，和「現在」「賽程」分頁同一個瀏覽器儲存（`follow-store`）。
 * 手機外框不在 `BoardFollowsProvider` 裡，所以不用它的 context，直接讀寫儲存（規則同它的 `follow`／`unfollow`）。
 */
export function useTeamFollows(snapshot: PublicTournamentV1) {
  const { code, name } = snapshot.tournament;
  const follows = useFollows();
  const [message, setMessage] = useState<string | null>(null);
  const stored = findFollowedTournament(follows, code)?.teamIds;
  const teamIds = useMemo(() => snapshot.teams.map((team) => team.id), [snapshot.teams]);
  const followed = useMemo(() => new Set(trustedFollowedTeamIds(stored ?? [], teamIds)), [stored, teamIds]);

  /** 追蹤或取消；回傳追蹤失敗的原因（例如超過上限），成功是 `null`。 */
  const toggle = useCallback((teamId: string): string | null => {
    if (followed.has(teamId)) {
      setMessage(null);
      updateFollows((current) => unfollowTeam(current, code, teamId));

      return null;
    }

    let limit: string | null = null;

    updateFollows((current) => {
      const result = followTeam(current, code, name, teamId, teamIds);

      if (result.outcome === 'limit') limit = findFollowedTournament(current, code) ? FOLLOW_MESSAGES.teamLimit : FOLLOW_MESSAGES.tournamentLimit;

      return result.state;
    });
    setMessage(limit);

    return limit;
  }, [followed, code, name, teamIds]);

  return { followed, message, toggle };
}
