import { StartTimingBadge } from '@/components/StartTimingBadge';
import { Badge, Icon } from '@/ds';
import { StatusBadge } from '@/components/StatusBadge';
import { BracketTree } from '@/components/BracketTree';
import { StageGroupTabs } from '@/components/StageGroupTabs';
import { bracketRoundLabel } from '@/lib/public/bracket-rounds';
import { parseBracketKey } from '@/lib/stages/bracket';
import { describeMatchKey, matchNumberLabel } from '@/lib/stages/labels';
import { formatScheduledTime } from '@/lib/stages/schedule';
import type { MatchRecord } from '@/lib/stages/types';
import type { GroupEliminationBracket } from './model';
import styles from './group-double-elim.module.css';

const REGION_ORDER = { winners: 0, losers: 1, grand_final: 2, placement: 3 } as const;

function mobileRounds(group: GroupEliminationBracket) {
  const rounds = new Map<string, { label: string; nodes: typeof group.nodes }>();
  const nodes = [...group.nodes].sort((left, right) => {
    const a = parseBracketKey(left.key);
    const b = parseBracketKey(right.key);
    return (REGION_ORDER[a?.region ?? 'placement'] - REGION_ORDER[b?.region ?? 'placement'])
      || (a?.round ?? 0) - (b?.round ?? 0)
      || (a?.index ?? 0) - (b?.index ?? 0);
  });

  for (const node of nodes) {
    const position = parseBracketKey(node.key);
    if (position === null) continue;
    const key = `${position.region}:${position.round}`;
    const section = rounds.get(key);
    const label = bracketRoundLabel('group_double_elim', position, 0);
    if (section) section.nodes.push(node);
    else rounds.set(key, { label, nodes: [node] });
  }

  return [...rounds.values()];
}

export function GroupDoubleElimView({
  stageId,
  groups,
  stageName,
  matches = [],
  viewer = false,
  formatCourt,
}: {
  stageId: string;
  groups: readonly GroupEliminationBracket[];
  stageName: string;
  matches?: readonly MatchRecord[];
  viewer?: boolean;
  formatCourt?: (courtNo: number) => string;
}) {
  const matchesByKey = new Map(matches.map((match) => [match.matchKey, match]));

  return (
    <div className={`${styles.groups} ${viewer ? styles.viewerGroups : ''}`}>
      <p className={styles.explanation}>
        各組分開進行雙敗淘汰，沒有冠軍賽。分組冠軍列第 1 名、分組亞軍列第 2 名；名次戰順帶決定的名次也會列出。
      </p>
      <StageGroupTabs
        stageId={stageId}
        ariaLabel={`${stageName}各組`}
        groups={groups.map((group) => ({ groupNo: group.groupNo, label: group.label }))}
      >
        {groups.map((group) => (
        <section key={group.groupNo} className={styles.group}>
          <header className={styles.groupHeader}>
            <div>
              <h4>{group.label} 組</h4>
              <p>{group.entrantCount} 隊 · {group.nodes.length} 場</p>
            </div>
            {group.advanceCount > 0 ? (
              <Badge tone="success" variant="soft">前 {group.advanceCount} 名晉級</Badge>
            ) : (
              <Badge tone="neutral" variant="soft">尚未設定晉級數</Badge>
            )}
          </header>

          <div className={styles.bracket} data-region-scroll={viewer || undefined} role={viewer ? 'region' : undefined} aria-label={viewer ? `${group.label} 組完整賽程圖，可左右及上下捲動` : undefined} tabIndex={viewer ? 0 : undefined}>
            {viewer && <p className={styles.explanation}>可左右與上下捲動查看完整賽程圖。</p>}
            <BracketTree
              scroll={viewer ? 'external' : 'contained'}
              matches={group.nodes}
              caption={`${stageName} ${group.label} 組對戰圖`}
              regionNames={{ winners: '勝部', losers: '敗部' }}
              footnote="敗部由勝部各輪落敗隊伍遞補；本組不打冠軍賽。"
            />
          </div>

          <div className={styles.mobileMatches} aria-label={`${group.label} 組依輪次排列的對戰`}>
            {mobileRounds(group).map((round) => (
              <section key={round.label} className={styles.mobileRound}>
                <h5>{round.label}</h5>
                {round.nodes.map((node) => {
                  const match = matchesByKey.get(node.key);
                  const scheduled = match === undefined ? null : formatScheduledTime(match);
                  const meta = [
                    matchNumberLabel(match?.matchNo ?? node.matchNo),
                    describeMatchKey(node.key, () => group.label),
                    match?.courtNo == null ? null : formatCourt?.(match.courtNo) ?? `場地 ${match.courtNo}`,
                    scheduled,
                  ].filter(Boolean).join(' · ');

                  return (
                    <div key={node.key} className={`${styles.mobileMatch} ${node.status === 'live' ? 'bocce-live-pulse' : ''}`} data-my-team-row>
                      <p>{meta}{node.actualClock != null && <span data-start-timing style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-1)' }}> · <Icon name="play" size={12} />實際 {node.actualClock}</span>}</p>
                      <div className={styles.mobileStatus} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
                        <StatusBadge status={node.status ?? (node.voided ? 'nop' : 'sched')} />
                        <StartTimingBadge timing={node.timing ?? null} overdueWindow={node.overdueWindow ?? null} />
                        {node.conditional && !node.voided && <span>若需要才打</span>}
                      </div>
                      {[node.a, node.b].map((side, index) => (
                        <div
                          key={index}
                          className={`${styles.mobileSide} ${side.won && node.status !== 'live' ? styles.mobileWinner : ''} ${side.empty || side.pending ? styles.mobileEmpty : ''}`}
                        >
                          <span data-team-id={side.teamId}>{side.name}</span>
                          <strong>{side.score ?? '—'}</strong>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </section>
            ))}
          </div>

          <div className={styles.placements}>
            <h5>組內名次</h5>
            {group.placements.length === 0 ? (
              <p className={styles.empty}>名次待比賽結果決定。</p>
            ) : (
              <ol>
                {group.placements.map((placement, index) => (
                  <li key={`${placement.rank}-${placement.team?.id ?? 'pending'}-${index}`}>
                    <span className={placement.advances ? styles.advancingRank : styles.rank}>
                      {placement.rankLabel}
                    </span>
                    <strong>{placement.team?.name ?? '待定'}</strong>
                    <span className={styles.source}>{placement.rank === 1 ? '分組冠軍' : placement.rank === 2 ? '分組亞軍' : placement.source}</span>
                    {placement.advances && <span className={styles.advancing}>晉級</span>}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
        ))}
      </StageGroupTabs>
    </div>
  );
}
