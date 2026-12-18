import { infoFixture } from './info-fixture';
import { noticeFixture } from './notice-fixture';
import { advancementFixture } from './adv-fixture';
import { OpsSpecimen } from './OpsSpecimen';
import { chartFixture } from './chart-fixture';
import { opsFixture, opsBoardFixture } from './ops-fixture';
import styles from './specimen.module.css';
import { boardFixture, boardStates, boardTitleFixture } from './fixture';

export const dynamic = 'force-dynamic';
export default async function BoardStyleCheck({ searchParams }: { searchParams: Promise<{ courts?: string; board?: string; feedbackClock?: string }> }) {
  const { courts, board, feedbackClock } = await searchParams;
  if (board === 'match-titles') return <OpsSpecimen data={boardTitleFixture()} features={{ announce: true, courtDisable: true }} tournamentId="synthetic" previewOnly revisionUrl="/style-check/board/revision" />;
  if (board === '207') return <OpsSpecimen data={boardStates[215].data} initialUi={{ courtDisables: true, courtDisableAwaitingMove: 3 }} features={{ announce: true, courtDisable: true }} tournamentId="synthetic" previewOnly revisionUrl="/style-check/board/revision" />;
  const info = board ? infoFixture(board) : null;
  if (info) return <OpsSpecimen {...info} features={{ announce: true, courtDisable: true }} tournamentId="synthetic" previewOnly revisionUrl="/style-check/board/revision" />;
  const notice = board ? noticeFixture(board) : null;
  if (notice) return <OpsSpecimen {...notice} features={{ announce: true, courtDisable: true }} tournamentId="synthetic" previewOnly revisionUrl="/style-check/board/revision" />;
  const advancement = board ? advancementFixture(board) : null;
  if (advancement) return <OpsSpecimen {...advancement} features={{ announce: true, courtDisable: true }} tournamentId="synthetic" previewOnly revisionUrl="/style-check/board/revision" />;
  const chart = board ? chartFixture(board) : null;
  if (chart) return <OpsSpecimen {...chart} features={{ announce: true, courtDisable: true }} tournamentId="synthetic" previewOnly revisionUrl="/style-check/board/revision" />;
  const state = boardStates[Number(board) as keyof typeof boardStates];
  if (board === '218' || board === 'ops-shell') return <OpsSpecimen data={opsBoardFixture()} ops={opsFixture} initialUi={{ tab: 'ops', stage: 'senior-rr', view: board === '218' ? 'rank' : 'chart' }} features={{ announce: true, courtDisable: true }} tournamentId="synthetic" previewOnly revisionUrl="/style-check/board/revision" />;
  const count = courts === '6' ? 6 : courts === '24' ? 24 : 16;
  return <div className={Number(board) === 176 ? styles.liveSpecimen : undefined}><OpsSpecimen data={state?.data ?? boardFixture(count)} initialUi={state && feedbackClock === 'run' ? { ...state.initialUi, freezeFeedback: false } : state?.initialUi} features={{ announce: true, courtDisable: true }} tournamentId="synthetic" previewOnly revisionUrl="/style-check/board/revision" /></div>;
}
