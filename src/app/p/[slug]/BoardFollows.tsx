'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  findFollowedTournament,
  FOLLOW_MESSAGES,
  followTeam,
  joinTournament,
  unfollowTeam,
} from '@/lib/public/follows';
import { trustedFollowedTeamIds } from '@/lib/public/my-team';

import { updateFollows, useFollows } from './follow-store';

/**
 * 一個公開頁上的隊伍追蹤（#123）：`TeamFinder`、`MyTeamHighlight` 與賽程「只看追蹤
 * 的隊伍」共用。
 *
 * 正式公開頁（`code` 有值）存在瀏覽器（`./follow-store`），也會出現在首頁「我的賽況」；
 * 主辦者預覽（`code` 為 null）沒有賽事代碼，只記在這一頁的記憶體，不進「我的賽況」。
 * `followedIds` 一律先經 `trustedFollowedTeamIds`：只留 UUID 且屬於本賽事的隊伍。
 */
interface BoardFollowsValue {
  followedIds: string[];
  follow: (teamId: string) => void;
  unfollow: (teamId: string) => void;
  /** 最近一次追蹤失敗的原因（達上限），沒有時為 null。 */
  notice: string | null;
}

const BoardFollowsContext = createContext<BoardFollowsValue>({
  followedIds: [],
  follow: () => {},
  unfollow: () => {},
  notice: null,
});

export function useBoardFollows(): BoardFollowsValue {
  return useContext(BoardFollowsContext);
}

export function BoardFollowsProvider({
  code,
  name,
  teamIds,
  children,
}: {
  code: string | null;
  name: string;
  teamIds: readonly string[];
  children?: ReactNode;
}) {
  const state = useFollows();
  const [previewIds, setPreviewIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const entry = code === null ? undefined : findFollowedTournament(state, code);
  const stored = code === null ? previewIds : entry?.teamIds;
  const followedIds = useMemo(() => trustedFollowedTeamIds(stored ?? [], teamIds), [stored, teamIds]);

  // 已加入的賽事：開公開頁時補上（或更新）名稱，舊資料遷移來的項目原本沒有名稱。
  const storedName = entry?.name;
  useEffect(() => {
    if (code === null || storedName === undefined || storedName === name || name === '') return;
    updateFollows((current) => joinTournament(current, code, name).state);
  }, [code, name, storedName]);

  const follow = useCallback((teamId: string) => {
    if (code === null) {
      setPreviewIds((ids) => (ids.includes(teamId) ? ids : [...ids, teamId]));
      return;
    }
    let outcome: string = 'followed';
    updateFollows((current) => {
      const result = followTeam(current, code, name, teamId, teamIds);
      outcome = result.outcome;
      return result.state;
    });
    setNotice(outcome === 'limit'
      ? (findFollowedTournament(state, code) ? FOLLOW_MESSAGES.teamLimit : FOLLOW_MESSAGES.tournamentLimit)
      : null);
  }, [code, name, teamIds, state]);

  const unfollow = useCallback((teamId: string) => {
    setNotice(null);
    if (code === null) {
      setPreviewIds((ids) => ids.filter((id) => id !== teamId));
      return;
    }
    updateFollows((current) => unfollowTeam(current, code, teamId));
  }, [code]);

  const value = useMemo(() => ({ followedIds, follow, unfollow, notice }), [followedIds, follow, unfollow, notice]);

  return <BoardFollowsContext.Provider value={value}>{children}</BoardFollowsContext.Provider>;
}
