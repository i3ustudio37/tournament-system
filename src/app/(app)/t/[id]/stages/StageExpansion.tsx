import type { ReactNode } from 'react';
import Link from 'next/link';
import { Icon } from '@/ds';
import { StageGroupTabs } from '@/components/StageGroupTabs';
import { StatusBadge } from '@/components/StatusBadge';
import type { DrawSnapshot, SwissDrawSnapshot } from '@/lib/engine';
import { pairSwissFirstRound } from '@/lib/engine/swiss';
import { generateScheduleHref } from '@/lib/organizer-flow';
import { groupLetter } from '@/lib/stages/labels';
import { classifyMatch } from '@/lib/stages/results';
import { STAGE_DRAW_STALE_MESSAGE, type StageDrawState } from '@/lib/stages/setup-draw';
import { hasSwissReservationShape } from '@/lib/stages/swiss';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { deriveStageDrawRowVerdict } from './stage-editor-model';
import styles from './StageExpansion.module.css';

export interface GroupTeamRow { teamId: string; slot: number; seed: number | null; }
/** Prefer the current draw order, then recorded entries, then actual matches. */
export function stageGroups(stage: StageRecord, entries: readonly { stageId: string; teamId: string; groupNo: number | null; seedInStage: number | null }[], matches: readonly MatchRecord[], draw?: DrawSnapshot): { groupNo: number; rows: GroupTeamRow[] }[] {
  if (draw?.kind === 'groups' || draw?.kind === 'group_double_elim') {
    const groups = draw.kind === 'group_double_elim' ? draw.bracketOrders : draw.groups;
    return groups.map((ids, index) => ({ groupNo: index + 1, rows: ids.map((teamId, i) => ({ teamId, slot: i + 1, seed: entries.find((entry) => entry.stageId === stage.id && entry.teamId === teamId)?.seedInStage ?? null })) }));
  }
  const grouped = new Map<number, Map<string, number | null>>();
  for (const entry of entries.filter((entry) => entry.stageId === stage.id && entry.groupNo !== null)) {
    const rows = grouped.get(entry.groupNo!) ?? new Map<string, number | null>();
    rows.set(entry.teamId, entry.seedInStage); grouped.set(entry.groupNo!, rows);
  }
  if (grouped.size === 0) for (const match of matches) {
    if (match.groupNo === null) continue;
    const rows = grouped.get(match.groupNo) ?? new Map<string, number | null>();
    for (const teamId of [match.teamAId, match.teamBId]) if (teamId !== null) rows.set(teamId, null);
    grouped.set(match.groupNo, rows);
  }
  return [...grouped].sort(([a], [b]) => a - b).map(([groupNo, rows]) => ({ groupNo,
    rows: [...rows].sort((a, b) => (a[1] ?? Infinity) - (b[1] ?? Infinity)).map(([teamId, seed], index) => ({ teamId, seed, slot: index + 1 })) }));
}

function SwissDrawPreview({ draw, names }: {
  draw: SwissDrawSnapshot;
  names: ReadonlyMap<string, { name: string }>;
}) {
  const nameOf = (id: string) => names.get(id)?.name ?? '（已刪除的隊伍）';
  return <section className={styles.group} data-draw-swiss="true" aria-label="首輪對戰">
    <header><h4>首輪對戰</h4></header>
    <div className={styles.tableWrap}>
      <table>
        <thead><tr><th scope="col">配對</th><th scope="col">隊伍 A</th><th scope="col">隊伍 B</th></tr></thead>
        <tbody>
          {pairSwissFirstRound(draw.order).map(({ key, a, b }, index) => (
            a.kind === 'team' && <tr key={key}>
              <td className={styles.number}>{b.kind === 'team' ? index + 1 : '輪空'}</td>
              <td>{nameOf(a.teamId)}</td>
              <td>{b.kind === 'team' ? nameOf(b.teamId) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </section>;
}

function stageMatchProgress(matches: readonly MatchRecord[]) {
  const playedMatches: MatchRecord[] = [];
  let reservations = 0;
  for (const match of matches) {
    if (hasSwissReservationShape(match)) reservations += 1;
    else if (classifyMatch(match).kind !== 'bye') playedMatches.push(match);
  }
  return { playedMatches, reservations };
}

export function StageExpansion({ tournamentId, divisionOrder = null, stage, stages, entries, teams, matches, draw, drawState, swissPanel }: {
  tournamentId: string; divisionOrder?: number | null; stage: StageRecord; stages: readonly StageRecord[];
  entries: readonly { stageId: string; teamId: string; groupNo: number | null; seedInStage: number | null }[];
  teams: readonly { id: string; name: string; org: string | null; seed: number | null }[];
  matches: readonly MatchRecord[]; draw?: DrawSnapshot; swissPanel?: ReactNode;
  /** Set only on a first stage that can be drawn before the schedule exists (#16). */
  drawState?: StageDrawState;
}) {
  const groups = stageGroups(stage, entries, matches, draw);
  const names = new Map(teams.map((team) => [team.id, team]));
  const grouped = stage.format === 'round_robin' || stage.format === 'group_double_elim';
  const hasEntries = entries.some((entry) => entry.stageId === stage.id);
  const drawn = draw !== undefined || hasEntries || (stage.stageOrder <= 1
    ? matches.length > 0
    : matches.some((match) => match.teamAId !== null || match.teamBId !== null));
  const { playedMatches, reservations } = stageMatchProgress(matches);
  const beforeSchedule = drawState !== undefined && matches.length === 0;
  const stale = beforeSchedule && drawState === 'stale';
  return <div className={styles.root}>
    {stale && <p className={styles.stale} role="status">{STAGE_DRAW_STALE_MESSAGE}</p>}
    {!drawn && !stale && <p className={styles.noDraw}>{beforeSchedule
      ? '尚未抽籤。按上方的「抽籤」先決定分組或籤表；也可以直接到「產生賽程」，產生時會自動抽籤。'
      : '尚未抽籤。到「產生賽程」產生整場賽事賽程時會一併抽籤，之後可在這裡查看各組隊伍與調整籤位。'}</p>}
    {drawn && grouped && groups.length > 0 && <StageGroupTabs variant="pills" stageId={stage.id} groups={groups.map((group) => ({ groupNo: group.groupNo, label: groupLetter(stages, stage.id, group.groupNo) }))} ariaLabel={`${stage.name}分組`}>
      {groups.map((group) => <section key={group.groupNo} className={styles.group}>
        <header><h4>{groupLetter(stages, stage.id, group.groupNo)} 組</h4><span>{group.rows.length} 隊 · {draw && 'method' in draw && draw.method === 'seed' ? '依種子蛇形' : stage.config.groupMethod === 'seed' ? '依種子蛇形' : stage.config.groupMethod === undefined ? '沿用舊分組方式' : '隨機分組'}</span>{draw?.adjusted && <StatusBadge semanticColor status="adj" />}</header>
        <div className={styles.tableWrap}><table><thead><tr><th scope="col">{draw === undefined ? '階段籤位' : '籤位'}</th><th scope="col">隊伍</th><th scope="col">單位</th><th scope="col">種子序</th><th scope="col">調整狀態</th></tr></thead><tbody>
          {group.rows.map((row) => { const team = names.get(row.teamId); return <tr key={row.teamId}><td className={styles.number}>{draw !== undefined ? row.slot : row.seed ?? '—'}</td><td>{team?.name ?? '（已刪除的隊伍）'}</td><td>{team?.org ?? '—'}</td><td className={styles.number}>{team?.seed ?? '—'}</td><td>{draw?.adjusted ? '已調整（此階段）' : '—'}</td></tr>; })}
        </tbody></table></div>
      </section>)}
    </StageGroupTabs>}
    {beforeSchedule && draw?.kind === 'bracket' && <section className={styles.group}>
      <header><h4>籤表</h4><span>{draw.order.length} 隊 · 依種子位置安排</span>{draw.adjusted && <StatusBadge semanticColor status="adj" />}</header>
      <div className={styles.tableWrap}><table><thead><tr><th scope="col">籤位</th><th scope="col">隊伍</th><th scope="col">單位</th><th scope="col">種子序</th><th scope="col">調整狀態</th></tr></thead><tbody>
        {draw.order.map((teamId, index) => { const team = names.get(teamId); return <tr key={teamId}><td className={styles.number}>{index + 1}</td><td>{team?.name ?? '（已刪除的隊伍）'}</td><td>{team?.org ?? '—'}</td><td className={styles.number}>{team?.seed ?? '—'}</td><td>{draw.adjusted ? '已調整（此階段）' : '—'}</td></tr>; })}
      </tbody></table></div>
    </section>}
    {draw?.kind === 'swiss' && <SwissDrawPreview draw={draw} names={names} />}
    {stage.format === 'swiss' && drawn && (draw?.kind !== 'swiss' || matches.length > 0) && <>
      <ol className={styles.rounds}>{Array.from({ length: stage.config.roundCount ?? 1 }, (_, index) => {
        const round = playedMatches.filter((match) => match.roundNo === index + 1);
        const completed = round.filter((match) => match.status === 'done').length;
        return <li key={index}><span>第 {index + 1} 輪</span><StatusBadge semanticColor status={round.length === 0 ? 'undrawn' : completed === round.length ? 'done' : round.some((match) => match.status === 'playing') ? 'live' : 'sched'} label={round.length === 0 ? '尚未配對' : completed === round.length ? '完成' : undefined} /><small>{round.length > 0 ? `${completed}／${round.length} 場完成` : '等待前一輪結果'}</small></li>;
      })}</ol>{swissPanel}
    </>}
    <div className={styles.summary}><p>{grouped ? `${stage.config.groupCount ?? groups.length} 組 · ` : ''}{matches.length === 0 ? '尚未產生賽程，產生後可到賽程表查看場次號、時間、場地與比分。' : `共 ${playedMatches.length} 場。場次號、時間、場地與比分請到賽程表查看。`}{reservations > 0 && `另有 ${reservations} 個預留時段。`}</p>
      <div className={styles.links}><Link href={generateScheduleHref(tournamentId, null, 'table')}>查看賽程表</Link>{stage.format === 'single_elim' || stage.format === 'double_elim' || stage.format === 'group_double_elim' ? <Link href={generateScheduleHref(tournamentId, divisionOrder, 'bracket', { stage: stage.stageOrder })}>查看對戰圖</Link> : null}</div>
    </div>
  </div>;
}

export interface StageDrawRowData {
  stage: StageRecord;
  entries: readonly { stageId: string; teamId: string; groupNo: number | null; seedInStage: number | null }[];
  matches: readonly MatchRecord[];
  draw?: DrawSnapshot;
  drawState?: StageDrawState;
  swissPanel?: ReactNode;
}

/** Board-aligned "2 抽籤" stage row (FmtR525Grp / FmtR527One / FmtR528W1024 / FmtDraw). */
export function StageDrawRow({
  tournamentId,
  divisionOrder,
  stageIndex,
  stages,
  teams,
  row,
  rosterWarning,
}: {
  tournamentId: string;
  divisionOrder: number | null;
  stageIndex: number;
  stages: readonly StageRecord[];
  teams: readonly { id: string; name: string; org: string | null; seed: number | null }[];
  row: StageDrawRowData;
  rosterWarning?: ReactNode;
}) {
  const { stage, entries, matches, draw, drawState, swissPanel } = row;
  const groups = stageGroups(stage, entries, matches, draw);
  const names = new Map(teams.map((team) => [team.id, team]));
  const grouped = stage.format === 'round_robin' || stage.format === 'group_double_elim';
  const { playedMatches, reservations } = stageMatchProgress(matches);
  const prevStage = stageIndex > 0 ? stages[stageIndex - 1] : undefined;
  const verdict = deriveStageDrawRowVerdict({
    stage,
    stageIndex,
    prevStage,
    teamCount: teams.length,
    hasDraw: draw !== undefined,
    hasEntries: entries.some((entry) => entry.stageId === stage.id),
    hasMatches: matches.length > 0,
    hasAssignedMatch: matches.some((match) => match.teamAId !== null || match.teamBId !== null),
    beforeScheduleSetupDrawState: drawState,
  });

  return (
    <div className={styles.drw} data-draw-stage={stage.id} data-draw-status={verdict.status}>
      <div className={styles.sn}>
        <b>階段 {stageIndex + 1}</b>
        <small>{stage.name || '未命名階段'}</small>
        {draw?.adjusted && <StatusBadge semanticColor status="adj" />}
      </div>

      {verdict.status === 'not_needed' && (
        <span className={styles.nod}>
          <Icon name="info" size={16} />
          <span>{verdict.reason}</span>
        </span>
      )}

      {verdict.status === 'undrawn' && verdict.stale && (
        <p className={styles.stale} role="status">{STAGE_DRAW_STALE_MESSAGE}</p>
      )}

      {verdict.status === 'undrawn' && !verdict.stale && (
        <span className={styles.nod}>{verdict.reason}</span>
      )}
      {rosterWarning}

      {verdict.status === 'drawn' && grouped && groups.length > 0 && (
        <div className={styles.gg} data-draw-groups="true">
          {groups.map((group) => (
            <section key={group.groupNo} className={styles.gc} aria-label={`${groupLetter(stages, stage.id, group.groupNo)} 組`}>
              <b>{groupLetter(stages, stage.id, group.groupNo)} 組</b>
              <ol>
                {group.rows.map((item) => {
                  const team = names.get(item.teamId);
                  return (
                    <li key={item.teamId} title={team?.name ?? '（已刪除的隊伍）'}>
                      <span>{team?.name ?? '（已刪除的隊伍）'}</span>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      )}

      {verdict.status === 'drawn' && !grouped && draw?.kind === 'bracket' && (
        <div className={styles.gg} data-draw-bracket="true">
          <section className={styles.gc} aria-label="籤表順序">
            <b>籤表</b>
            <ol>
              {draw.order.map((teamId) => {
                const team = names.get(teamId);
                return (
                  <li key={teamId} title={team?.name ?? '（已刪除的隊伍）'}>
                    <span>{team?.name ?? '（已刪除的隊伍）'}</span>
                  </li>
                );
              })}
            </ol>
          </section>
        </div>
      )}

      {verdict.status === 'drawn' && draw?.kind === 'swiss' && <SwissDrawPreview draw={draw} names={names} />}

      {verdict.status === 'drawn' && stage.format === 'swiss' && (draw?.kind !== 'swiss' || matches.length > 0) && (
        <>
          <ol className={styles.rounds}>
            {Array.from({ length: stage.config.roundCount ?? 1 }, (_, index) => {
              const round = playedMatches.filter((match) => match.roundNo === index + 1);
              const completed = round.filter((match) => match.status === 'done').length;
              return (
                <li key={index}>
                  <span>第 {index + 1} 輪</span>
                  <StatusBadge semanticColor
                    status={
                      round.length === 0
                        ? 'undrawn'
                        : completed === round.length
                          ? 'done'
                          : round.some((match) => match.status === 'playing')
                            ? 'live'
                            : 'sched'
                    }
                    label={round.length === 0 ? '尚未配對' : completed === round.length ? '完成' : undefined}
                  />
                  <small>{round.length > 0 ? `${completed}／${round.length} 場完成` : '等待前一輪結果'}</small>
                </li>
              );
            })}
          </ol>
          {swissPanel}
        </>
      )}

      {verdict.status === 'drawn' && (matches.length > 0 || (!grouped && draw?.kind !== 'bracket' && stage.format !== 'swiss')) && (
        <div className={styles.summary}>
          <p>
            {grouped ? `${stage.config.groupCount ?? groups.length} 組 · ` : ''}
            {matches.length === 0
              ? '尚未產生賽程，產生後可到賽程表查看場次號、時間、場地與比分。'
              : `共 ${playedMatches.length} 場。場次號、時間、場地與比分請到賽程表查看。`}
            {reservations > 0 && `另有 ${reservations} 個預留時段。`}
          </p>
          <div className={styles.links}>
            <Link href={generateScheduleHref(tournamentId, null, 'table')}>查看賽程表</Link>
            {(stage.format === 'single_elim' || stage.format === 'double_elim' || stage.format === 'group_double_elim') && (
              <Link href={generateScheduleHref(tournamentId, divisionOrder, 'bracket', { stage: stage.stageOrder })}>查看對戰圖</Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
