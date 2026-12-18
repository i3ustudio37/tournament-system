'use client';

import { useState } from 'react';
import { Icon } from '@/ds';
import {
  findFollowedTournament,
  FOLLOW_MESSAGES,
  joinTournament,
  removeTournament,
} from '@/lib/public/follows';

import { updateFollows, useFollows } from './follow-store';
import styles from './board.module.css';

/**
 * 公開頁頁首「加入我的賽況」（#123，對齊 App 1.1.0 Q7＝A）：先瀏覽不加入，按了才把
 * 這場賽事加到首頁「我的賽況」；已加入時顯示「已加入」並可移除。追蹤任一隊仍會自動
 * 加入（`BoardFollowsProvider`）。移除會一併清掉這場追蹤的隊伍，與首頁的「移除」相同。
 */
export function JoinFollowButton({ code, name }: { code: string; name: string }) {
  const state = useFollows();
  const [notice, setNotice] = useState<string | null>(null);
  const entry = findFollowedTournament(state, code);

  if (entry !== undefined) {
    return <div className={`no-print ${styles.joinFollow}`} data-join-follow="joined">
      <span className={styles.joinFollowState}><Icon name="5071-check" size={18} />已加入我的賽況</span>
      <button type="button" className={styles.joinFollowRemove} onClick={() => {
        setNotice(null);
        updateFollows((current) => removeTournament(current, code));
      }}>
        {entry.teamIds.length > 0 ? `移除（含 ${entry.teamIds.length} 支追蹤的隊伍）` : '移除'}
      </button>
    </div>;
  }

  return <div className={`no-print ${styles.joinFollow}`} data-join-follow="not-joined">
    <button type="button" className={styles.joinFollowAdd} onClick={() => {
      let outcome = 'joined';
      updateFollows((current) => {
        const joined = joinTournament(current, code, name);
        outcome = joined.outcome;
        return joined.state;
      });
      setNotice(outcome === 'limit' ? FOLLOW_MESSAGES.tournamentLimit : null);
    }}>
      <Icon name="5071-plus" size={18} />加入我的賽況
    </button>
    {notice !== null && <span role="status" className={styles.joinFollowNotice}>{notice}</span>}
  </div>;
}
