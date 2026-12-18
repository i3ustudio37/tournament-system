'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/ds';
import { stageFinishedPrompt, finishedPromptKey, type StageList, type FinishedPrompt } from '@/lib/board/ops-model';
import { BoardDialog } from './BoardDialog';
import styles from './notices.module.css';

export type { FinishedPrompt } from '@/lib/board/ops-model';
export function StageFinished({ prompt, onClose, onGo }: { prompt: FinishedPrompt; onClose: () => void; onGo: () => void }) {
  return <BoardDialog label={prompt.title} className={styles.stage} onClose={onClose}>
    <div className={styles.stageHeader}><h3>{prompt.title}</h3><button className={styles.stageClose} aria-label="關閉" onClick={onClose}><Icon name="x" size={20} /></button></div>
    <div className={styles.stageFooter}><button className={styles.primary} onClick={onGo}>{prompt.view === 'draw' ? `抽第 ${prompt.round! + 1} 輪` : '前往晉級處理'}</button></div>
  </BoardDialog>;
}
/** Capture only transitions observed here; a fresh mount never prompts completed stages. */
export function useFinishedPrompts(list: StageList | undefined, tournamentId: string, blocked: boolean, initial?: FinishedPrompt) {
  const [previous, setPrevious] = useState(list);
  const [queue, setQueue] = useState<FinishedPrompt[]>(initial ? [initial] : []);
  if (list !== previous) {
    setPrevious(list);
    if (list && previous) setQueue((current) => {
      const keys = new Set(current.map(finishedPromptKey));
      return [...current, ...stageFinishedPrompt(previous, list).filter((prompt) => !keys.has(finishedPromptKey(prompt)))];
    });
  }
  const [shown, setShown] = useState<FinishedPrompt | null>(null);
  useEffect(() => {
    if (blocked || shown || !queue.length) return;
    const seenKey = `board-stage-finished:${tournamentId}`;
    const seen = new Set<string>(JSON.parse(sessionStorage.getItem(seenKey) ?? '[]'));
    const prompt = queue.find((entry) => !seen.has(finishedPromptKey(entry)));
    // The session marker is external state; drain only after checking it on the client.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setQueue([]);
    if (!prompt) return;
    seen.add(finishedPromptKey(prompt)); sessionStorage.setItem(seenKey, JSON.stringify([...seen]));
    setShown(prompt);
    setQueue(queue.filter((entry) => finishedPromptKey(entry) !== finishedPromptKey(prompt)));
  }, [blocked, shown, queue, tournamentId]);
  return { prompt: shown, dismiss: () => setShown(null), reopened: (stageId: string) => {
    setShown((prompt) => prompt?.stageId === stageId ? null : prompt);
    setQueue((entries) => entries.filter((prompt) => prompt.stageId !== stageId));
    const key = `board-stage-finished:${tournamentId}`;
    const seen: string[] = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    sessionStorage.setItem(key, JSON.stringify(seen.filter((entry) => !entry.startsWith(`${stageId}:`))));
  } };
}
