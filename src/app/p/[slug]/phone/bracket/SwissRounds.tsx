'use client';

import { useState } from 'react';
import { layoutTree, type BracketRound } from '@participant/model/bracket';
import { isFollowedMatch } from '@participant/model/schedule-filter';
import { Chip } from '../schedule/Chip';
import { TeamName } from '../info/TeamPanel';
import { MatchCard } from './MatchCard';
import { defaultRound } from './rounds';
import styles from './bracket.module.css';

/** 瑞士制（同 App `RoundPager`）：「輪次」chip 列（預設第一個還有沒打完的輪次）＋該輪的比賽卡片。只有一輪時是純標題。 */
export function SwissRounds({ rounds, wide = false, followed }: { rounds: BracketRound[]; wide?: boolean; followed: ReadonlySet<string> }) {
  const [selected, setSelected] = useState(() => rounds[defaultRound(rounds)]?.key ?? '');
  const round = rounds.find((item) => item.key === selected) ?? rounds[0];

  if (!round) return null;

  // 同 App BracketTab.Tree：每輪一欄、所有比賽同時展開，不畫連線。
  if (wide) {
    const box = { width: 208, height: 76, colGap: 32, rowGap: 12, headerHeight: 28 };
    const layout = layoutTree(rounds, box);
    const cards = new Map(rounds.flatMap((item) => item.matches.map((card) => [card.row.id, card] as const)));
    return (
      <div className={styles.swissTree} data-swiss-tree>
        <div className={styles.treeCanvas} style={{ width: layout.width, height: layout.height }}>
          {rounds.map((item, index) => <span key={item.key} className={styles.roundHead} style={{ left: index * (box.width + box.colGap), width: box.width }}>{item.title}</span>)}
          {layout.boxes.map((item) => {
            const { row } = cards.get(item.matchId)!;
            const scores = row.score?.split(' : ');
            return (
              <div key={item.matchId} className={styles.swissMatch} data-swiss-match={row.id} data-followed={isFollowedMatch(row, followed) ? '' : undefined} data-playing={row.badge === 'playing' ? '' : undefined}
                aria-label={`${[row.matchNo, row.title?.title].filter(Boolean).join(' · ') || '場次'}：${row.a.name} ${row.score ?? '對'} ${row.b.name}${isFollowedMatch(row, followed) ? '（追蹤）' : ''}`}
                style={{ left: item.x, top: item.y, width: box.width, height: box.height }}>
                <span className={styles.smallMeta}>{[row.matchNo, row.badge === 'pending' ? row.time : row.badgeLabel].filter(Boolean).join(' · ')}</span>
                {[row.a, row.b].map((side, index) => (
                  <div key={index} className={styles.teamLine}>
                    <span className={styles.swissName} data-tbd={!side.teamId ? '' : undefined} data-emphasis={side.winner || (side.teamId !== null && followed.has(side.teamId)) ? '' : undefined}><TeamName teamId={side.teamId}>{side.teamId ? side.name : side.hint ?? side.name}</TeamName></span>
                    {scores?.[index] !== undefined && <span className={styles.swissScore} data-emphasis={side.winner ? '' : undefined}>{scores[index]}</span>}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.rounds}>
      {rounds.length > 1
        ? (
          <div className={styles.roundChips} role="group" aria-label="輪次">
            {rounds.map((item) => <Chip key={item.key} label={item.title} selected={item.key === round.key} onClick={() => setSelected(item.key)} />)}
          </div>
        )
        : <h2 className={styles.roundTitle}>{round.title}</h2>}
      <div className={styles.cards}>
        {round.matches.map((match) => <MatchCard key={match.row.id} row={match.row} followed={followed} />)}
      </div>
    </div>
  );
}
