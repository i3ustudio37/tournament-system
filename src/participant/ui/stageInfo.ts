/** 公開摘要的顯示轉換；不從賽果重算排名或晉級。未知文字保留原文。 */
import type { PublicStageSummaryV1, PublicTournamentV1 } from '@contract/v1';
import { dateKey, formatClock, formatDay } from '../model/format';
export interface StageFact { label: string; value: string }
export function stageInfo(stage: PublicStageSummaryV1, snapshot?: PublicTournamentV1) {
  const item = (label: string) => stage.items.find((i) => i.label === label)?.value.trim();
  const points = item('分數')?.match(/先拿到\s*(\d+)\s*分/);
  const time = item('時間');
  const timed = time?.match(/限時\s*(\d+)\s*分鐘/);
  const ends = time?.match(/每場\s*(\d+)\s*局/);
  const metrics: StageFact[] = [];
  if (item('分數')) metrics.push({ label: '分數', value: points ? `${points[1]} 分` : item('分數')! });
  if (time) metrics.push({ label: ends ? '局數' : '時間', value: timed ? `${timed[1]} 分鐘` : ends ? `${ends[1]} 局` : time.startsWith('不限時') ? '不限時' : time });
  const timeUp = time?.match(/時間到(再打\s*\d+\s*局|不加局)/)?.[1];
  const tied = time?.includes('同分記平手') ? '平手' : '加賽一局';
  if (timed) metrics.push({ label: '時間到', value: timeUp ?? '得分高者勝' }, { label: '同分', value: tied });
  if (ends) metrics.push({ label: '局數到', value: '得分高者勝' }, { label: '同分', value: tied });
  const facts: StageFact[] = [];
  const scale = item('分組') ?? item('輪次');
  // 淘汰制的「輪數依隊數／輪空」屬於詳情，不塞入卡片。
  if (scale && !scale.includes('輪空')) facts.push({ label: item('分組') ? '分組' : '輪次', value: scale });
  let advance = item('晉級');
  const groups = item('分組')?.match(/^(\d+)\s*組$/);
  const count = advance?.match(/^(?:前\s*(\d+)\s*名|共\s*(\d+)\s*隊)晉級/);
  const n = Number(count?.[1] ?? count?.[2]);
  if (groups && n && n % Number(groups[1]) === 0) advance = `每組取 ${n / Number(groups[1])} 名晉級下一階段`;
  if (advance && !advance.includes('最後一個階段')) facts.push({ label: '晉級', value: advance });
  const details: StageFact[] = [];
  if (stage.formatLine.trim()) details.push({ label: '說明', value: stage.formatLine });
  if (item('輪次')?.includes('輪空')) details.push({ label: '輪空', value: item('輪次')! });
  if (stage.grandFinal) details.push({ label: '冠軍賽', value: `${stage.grandFinal.label}：${stage.grandFinal.hint}` });
  if (snapshot) {
    const scope = snapshot.results.finalPlacements.find((p) => p.stageId === stage.stageId)?.scope;
    if (scope) details.push({ label: '取幾名', value: `前 ${scope} 名` });
    const matches = snapshot.matches.filter((m) => m.stageId === stage.stageId && !m.voided);
    // placement 不一定是季軍賽（也可能是 5–8 名）；必須由公開名稱確認。
    const third = matches.some((m) => !m.bye && (m.bracket?.region === 'placement' || !m.bracket) && /季軍|第三名|3[、–—-]4|三[、四]名/.test(`${m.bracket?.roundLabel ?? ''} ${m.label}`));
    if (third) details.push({ label: '季軍賽', value: '有' });
    const first = matches.filter((m) => !m.bye && m.scheduledAt && Number.isFinite(Date.parse(m.scheduledAt))).sort((a, b) => Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!))[0];
    if (first) {
      const day = dateKey(first.scheduledAt, snapshot.timeZone);
      if (day) details.push({ label: '開打時間', value: `${formatDay(day)} ${first.exactTime ? '' : '約 '}${formatClock(first.scheduledAt, snapshot.timeZone)}` });
    }
  }
  if (item('場地')) details.splice(details.findIndex((d) => d.label === '開打時間') < 0 ? details.length : details.length - 1, 0, { label: '場地佔用', value: item('場地')! });
  return { metrics, facts, details };
}
