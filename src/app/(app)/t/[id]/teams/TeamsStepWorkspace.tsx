'use client';

import { useRouter } from 'next/navigation';
import { useActionState, useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { ButtonLink, Callout, Badge, Button, Icon } from '@/ds';
import type { DivisionStepNextTarget } from '@/lib/organizer-flow';
import type { RosterConfirmationActionState } from '@/lib/teams/roster-confirmation';
import { needsRenumber, sortTeamsByOrg } from '@/lib/teams/roster-order';
import { MAX_EVENT_TEAMS, MAX_TEAMS } from '@/lib/teams/types';
import { DivisionPrintButton } from '../printing/OrganizerPrintButtons';
import {
  addTeam, confirmImport, confirmPasteTeams, editTeam, previewImport, previewPasteTeams, removeTeam,
  reorderTeams, type ReorderTeamsState,
} from './actions';
import { setRosterConfirmation } from './confirmation-actions';
import { ExcelImportDialog } from './ExcelImportDialog';
import { teamsFingerprint } from './fingerprint';
import { PasteTeamsPanel } from './PasteTeamsPanel';
import { TeamControls } from './TeamControls';
import type { EditableTeam } from './TeamDialog';
import { TeamOrderEditor } from './TeamOrderEditor';
import { TeamsStepTable } from './TeamsStepTable';
import { AddTeamButton } from './TeamTools';
import orderStyles from './TeamOrderEditor.module.css';
import styles from './TeamsStep.module.css';

const INITIAL_CONFIRM_STATE: RosterConfirmationActionState = {
  error: null,
  savedAt: null,
  confirmed: null,
};

const CLOCK = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function TeamsStepWorkspace({
  tournamentId,
  division,
  teams,
  totalTournamentTeamCount,
  divisionsWithStages,
  overCap,
  atLimit,
  isPublished,
  rosterConfirmed,
  rosterConfirmationReadable,
  nextTarget,
  confirmActionFn = setRosterConfirmation,
  reorderActionFn,
  addActionFn,
  editActionFn,
  removeActionFn,
  pastePreviewFn,
  pasteConfirmFn,
  excelPreviewFn,
  excelConfirmFn,
  specimenMode = false,
}: {
  tournamentId: string;
  division: { id: string; name: string; stageCount: number };
  teams: readonly EditableTeam[];
  totalTournamentTeamCount: number;
  divisionsWithStages: readonly string[];
  overCap: string | null;
  atLimit: boolean;
  isPublished: boolean;
  rosterConfirmed: boolean;
  rosterConfirmationReadable: boolean;
  nextTarget: DivisionStepNextTarget | null;
  confirmActionFn?: typeof setRosterConfirmation;
  reorderActionFn?: typeof reorderTeams;
  addActionFn?: typeof addTeam;
  editActionFn?: typeof editTeam;
  removeActionFn?: typeof removeTeam;
  pastePreviewFn?: typeof previewPasteTeams;
  pasteConfirmFn?: typeof confirmPasteTeams;
  excelPreviewFn?: typeof previewImport;
  excelConfirmFn?: typeof confirmImport;
  specimenMode?: boolean;
}) {
  const router = useRouter();
  const [confirmState, confirmAction, confirmPending] = useActionState(
    confirmActionFn,
    INITIAL_CONFIRM_STATE,
  );
  const fingerprint = teamsFingerprint(teams);
  const firstFingerprint = useRef(fingerprint);
  const lastConfirmSavedAt = useRef<number | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [ordering, setOrdering] = useState<{
    divisionId: string;
    order: readonly EditableTeam[];
    error: string | null;
  } | null>(null);
  const [reorderPending, startReorder] = useTransition();
  const activeOrder = ordering?.divisionId === division.id ? ordering : null;

  function completeOrder() {
    if (activeOrder === null || reorderPending) return;
    if (!needsRenumber(teams, activeOrder.order)) {
      setOrdering(null);
      return;
    }

    const formData = new FormData();
    formData.set('tournamentId', tournamentId);
    formData.set('divisionId', division.id);
    formData.set('teamIds', JSON.stringify(activeOrder.order.map((team) => team.id)));
    setOrdering({ ...activeOrder, error: null });

    startReorder(async () => {
      let result: ReorderTeamsState;
      try {
        result = await (reorderActionFn ?? reorderTeams)({ error: null, savedAt: null }, formData);
      } catch {
        result = { error: '無法儲存，請稍後再試。', savedAt: null };
      }

      if (result.error !== null) {
        setOrdering({ ...activeOrder, error: result.error });
      } else {
        setOrdering(null);
        if (result.savedAt !== null) setSavedAt(CLOCK.format(result.savedAt));
        if (!specimenMode) router.refresh();
      }
    });
  }

  useEffect(() => {
    if (fingerprint === firstFingerprint.current) return;
    firstFingerprint.current = fingerprint;
    setSavedAt(CLOCK.format(new Date()));
    if (!specimenMode) {
      // Refresh parent layout (stepper & left rail) so DB trigger clearing confirmation is reflected immediately.
      router.refresh();
    }
  }, [fingerprint, router, specimenMode]);

  useEffect(() => {
    if (confirmState.savedAt === null || confirmState.savedAt === lastConfirmSavedAt.current) return;
    lastConfirmSavedAt.current = confirmState.savedAt;
    setSavedAt(CLOCK.format(new Date()));
    if (!specimenMode) {
      router.refresh();
    }
  }, [confirmState.savedAt, router, specimenMode]);

  const showConfirmControls = teams.length > 0 && rosterConfirmationReadable;
  const showIncompleteHint = nextTarget?.isLastDivision === true && nextTarget.incompleteHint !== null;
  const incompleteHint = showIncompleteHint ? nextTarget.incompleteHint : null;

  const withFailureRefresh = useCallback(
    <State extends { error: string | null }>(
      fn: (prev: State, formData: FormData) => Promise<State>,
    ) =>
      async (prev: State, formData: FormData): Promise<State> => {
        try {
          const result = await fn(prev, formData);
          if (!specimenMode && result.error !== null) {
            // Re-sync confirmation status when a mutation fails (e.g. overwrite rollback).
            router.refresh();
          }
          return result;
        } catch (error) {
          if (!specimenMode) {
            router.refresh();
          }
          throw error;
        }
      },
    [router, specimenMode],
  );

  const handleAddTeam = useCallback(
    (prev: Parameters<typeof addTeam>[0], formData: FormData) =>
      withFailureRefresh(addActionFn ?? addTeam)(prev, formData),
    [addActionFn, withFailureRefresh],
  );
  const handleEditTeam = useCallback(
    (prev: Parameters<typeof editTeam>[0], formData: FormData) =>
      withFailureRefresh(editActionFn ?? editTeam)(prev, formData),
    [editActionFn, withFailureRefresh],
  );
  const handleRemoveTeam = useCallback(
    (prev: Parameters<typeof removeTeam>[0], formData: FormData) =>
      withFailureRefresh(removeActionFn ?? removeTeam)(prev, formData),
    [removeActionFn, withFailureRefresh],
  );
  const handlePasteConfirm = useCallback(
    (prev: Parameters<typeof confirmPasteTeams>[0], formData: FormData) =>
      withFailureRefresh(pasteConfirmFn ?? confirmPasteTeams)(prev, formData),
    [pasteConfirmFn, withFailureRefresh],
  );
  const handleExcelConfirm = useCallback(
    (prev: Parameters<typeof confirmImport>[0], formData: FormData) =>
      withFailureRefresh(excelConfirmFn ?? confirmImport)(prev, formData),
    [excelConfirmFn, withFailureRefresh],
  );

  return (
    <section className={styles.main} aria-label={`${division.name}隊伍名單`}>
      <div className={styles.pageHeader}>
        <h2>{division.name}</h2>
        <span className={styles.divisionCount}>{teams.length} 隊</span>
        <span className={styles.spacer} />
        {rosterConfirmationReadable && (
          rosterConfirmed ? (
            <Badge tone="success" variant="soft" size="md">
              <Icon name="check" size={14} />
              <span>完成</span>
            </Badge>
          ) : (
            <Badge tone="neutral" variant="soft" size="md">
              <span>未完成</span>
              <span className={styles.badgeDetail}>
                {teams.length === 0 ? '尚無隊伍' : '名單未確認'}
              </span>
            </Badge>
          )
        )}
      </div>

      {activeOrder !== null ? (
        <div className={styles.toolbar} role="toolbar" aria-label="隊伍名單工具列">
          <Button
            variant="secondary"
            size="md"
            disabled={reorderPending}
            onClick={() => setOrdering({ ...activeOrder, order: sortTeamsByOrg(activeOrder.order) })}
          >
            依單位排序
          </Button>
          <span className={styles.toolbarSpacer} aria-hidden="true" />
          <Button variant="ghost" size="md" disabled={reorderPending} onClick={() => setOrdering(null)}>
            取消
          </Button>
          <Button variant="primary" size="md" loading={reorderPending} onClick={completeOrder}>
            完成
          </Button>
        </div>
      ) : teams.length > 0 && (
        <div className={styles.toolbar} role="toolbar" aria-label="隊伍名單工具列">
          <div className={styles.triggerItem}>
            <AddTeamButton
              key={division.id}
              size="md"
              disabled={isPublished || atLimit}
              tournamentId={tournamentId}
              divisionId={division.id}
              divisionName={division.name}
              isPublished={isPublished}
              actionFn={handleAddTeam}
            />
          </div>
          <div className={styles.triggerItem}>
            <PasteTeamsPanel
              key={`paste-${division.id}`}
              triggerSize="md"
              tournamentId={tournamentId}
              divisionId={division.id}
              divisionName={division.name}
              teamCount={teams.length}
              isPublished={isPublished}
              previewActionFn={pastePreviewFn}
              confirmActionFn={handlePasteConfirm}
            />
          </div>
          <div className={styles.triggerItem}>
            <ExcelImportDialog
              key={`excel-${division.id}`}
              triggerSize="md"
              tournamentId={tournamentId}
              divisionId={division.id}
              divisionsWithStages={divisionsWithStages}
              isPublished={isPublished}
              previewActionFn={excelPreviewFn}
              confirmActionFn={handleExcelConfirm}
            />
          </div>
          <a
            href="/api/teams/template"
            download
            className={`${styles.toolbarGhostLink} ${styles.toolbarDownload}`}
            aria-label="下載範本"
            title="下載範本"
          >
            <Icon name="download" size={16} />
            <span className={styles.toolbarIconLabel}>下載範本</span>
          </a>
          <span className={styles.toolbarSpacer} aria-hidden="true" />
          {!isPublished && teams.length >= 2 && (
            <Button
              variant="secondary"
              size="md"
              iconLeft="grip-vertical"
              className={orderStyles.editOrder}
              onClick={() => setOrdering({ divisionId: division.id, order: teams, error: null })}
            >
              編輯順序
            </Button>
          )}
          <DivisionPrintButton
            key={division.id}
            tournamentId={tournamentId}
            kind="roster"
            divisionId={division.id}
            fallbackDivisions={[division]}
            variant="ghost"
            size="md"
            className={styles.toolbarPrint}
            aria-label="列印名單"
            title="列印名單"
          ><span className={styles.toolbarIconLabel}>列印名單</span></DivisionPrintButton>
        </div>
      )}

      <div className={styles.notices}>
        {isPublished && (
          <Callout
            tone="info"
            title="設定已鎖定"
            body="賽事已發布：無法新增、刪除、匯入隊伍或調整順序，也無法修改種子序；隊伍名稱、單位與隊職員姓名仍可修改。"
          />
        )}
        {teams.length > 0 && division.stageCount > 0 && (
          <Callout
            tone="info"
            title="已新增賽制階段"
            body="刪除隊伍會讓該隊在已產生賽程中的籤位變成空白，可能需要重新產生賽程。"
          />
        )}
        {overCap && (
          <Callout
            tone="warning"
            title="超過規程的隊數上限"
            body={`${overCap}仍可繼續新增；需要時請到「組別」調整上限或名單。`}
          />
        )}
        {atLimit && (
          <Callout
            tone="warning"
            title="隊伍數已達上限"
            body={`每組別最多 ${MAX_TEAMS} 隊，整場賽事最多 ${MAX_EVENT_TEAMS} 隊。追加前請先調整名單；Excel 覆寫仍會依預覽結果檢查。`}
          />
        )}
        {confirmState.error && (
          <Callout
            tone="danger"
            role="alert"
            title="無法修改名單確認"
            body={confirmState.error}
          />
        )}
        {activeOrder?.error && (
          <Callout tone="danger" role="alert" title="無法調整順序" body={activeOrder.error} />
        )}
      </div>

      {activeOrder !== null ? (
        <TeamOrderEditor
          key={division.id}
          order={activeOrder.order}
          disabled={reorderPending}
          onChange={(order) => setOrdering({ ...activeOrder, order })}
        />
      ) : teams.length === 0 ? (
        <div className={styles.emptyCard}>
          <span className={styles.emptyIcon} aria-hidden="true">
            <Icon name="users" size={40} />
          </span>
          <b className={styles.emptyTitle}>尚無隊伍</b>
          <div className={styles.tiles}>
            <div className={styles.triggerItem}>
              <AddTeamButton
                key={division.id}
                disabled={isPublished || atLimit}
                tournamentId={tournamentId}
                divisionId={division.id}
                divisionName={division.name}
                isPublished={isPublished}
                actionFn={handleAddTeam}
                renderTrigger={(open, disabled) => (
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    iconLeft="plus"
                    disabled={disabled}
                    onClick={open}
                  >
                    一隊一隊新增
                  </Button>
                )}
              />
            </div>
            <div className={styles.triggerItem}>
              <PasteTeamsPanel
                key={`paste-${division.id}`}
                tournamentId={tournamentId}
                divisionId={division.id}
                divisionName={division.name}
                teamCount={teams.length}
                isPublished={isPublished}
                previewActionFn={pastePreviewFn}
                confirmActionFn={handlePasteConfirm}
                renderTrigger={(open, disabled) => (
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    iconLeft="clipboard"
                    disabled={disabled}
                    onClick={open}
                  >
                    貼上名單
                  </Button>
                )}
              />
            </div>
            <div className={styles.triggerItem}>
              <ExcelImportDialog
                key={`excel-${division.id}`}
                tournamentId={tournamentId}
                divisionId={division.id}
                divisionsWithStages={divisionsWithStages}
                isPublished={isPublished}
                previewActionFn={excelPreviewFn}
                confirmActionFn={handleExcelConfirm}
                renderTrigger={(open, disabled) => (
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    iconLeft="file-spreadsheet"
                    disabled={disabled}
                    onClick={open}
                  >
                    Excel 匯入
                  </Button>
                )}
              />
            </div>
          </div>
          <a href="/api/teams/template" download className={styles.templateLink}>
            <Icon name="download" size={16} />
            下載 Excel 範本
          </a>
        </div>
      ) : (
        <TeamsStepTable
          teams={teams}
          divisionName={division.name}
          renderControls={(team) => (
            <TeamControls
              tournamentId={tournamentId}
              divisionId={division.id}
              divisionName={division.name}
              team={team}
              hasStages={division.stageCount > 0}
              isPublished={isPublished}
              editActionFn={handleEditTeam}
              removeActionFn={handleRemoveTeam}
            />
          )}
        />
      )}

      {activeOrder === null && (
        <>
          {(teams.length > 0 || totalTournamentTeamCount > teams.length) && (
            <div className={styles.exportActions}>
              {teams.length > 0 && (
                <a
                  href={`/t/${tournamentId}/teams/export?division=${division.id}`}
                  className={styles.exportLink}
                >
                  <Icon name="download" size={16} />
                  匯出此組別
                </a>
              )}
              {totalTournamentTeamCount > teams.length && (
                <a
                  href={`/t/${tournamentId}/teams/export`}
                  className={styles.exportLink}
                >
                  <Icon name="download" size={16} />
                  匯出全部組別
                </a>
              )}
            </div>
          )}
          <div className={styles.bottomBar} role="region" aria-label="步驟操作">
            {teams.length > 0 && (
              <span className={styles.saveStatus} role="status" aria-live="polite">
                <Icon name="check" size={16} className={styles.saveIcon} />
                <span>{savedAt ? `已自動儲存 · ${savedAt}` : '已自動儲存'}</span>
              </span>
            )}

            <div className={styles.bottomActions}>
              {showConfirmControls && (
                <form action={confirmAction} className={styles.confirmForm}>
                  <input type="hidden" name="tournamentId" value={tournamentId} />
                  <input type="hidden" name="divisionId" value={division.id} />
                  <input type="hidden" name="confirmed" value={rosterConfirmed ? 'false' : 'true'} />
                  {rosterConfirmed ? (
                    <>
                      <Button
                        type="submit"
                        variant="secondary"
                        size="md"
                        iconLeft="check"
                        loading={confirmPending}
                        aria-pressed="true"
                        className={styles.confirmActive}
                      >
                        名單已確認
                      </Button>
                      <Button
                        type="submit"
                        variant="ghost"
                        size="sm"
                        disabled={confirmPending}
                        className={styles.undoButton}
                      >
                        取消確認
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="submit"
                      variant="secondary"
                      size="md"
                      iconLeft="check"
                      loading={confirmPending}
                      aria-pressed="false"
                    >
                      名單確認
                    </Button>
                  )}
                </form>
              )}

              {showConfirmControls && incompleteHint !== null && (
                <span className={styles.bottomSep} aria-hidden="true" />
              )}

              {incompleteHint && (
                <ButtonLink variant="secondary" href={incompleteHint.href}
                  style={{ height: 'auto', gap: 6, padding: 'calc(var(--space-1) + var(--border-w)) var(--space-3)', borderRadius: 'var(--radius-pill)', font: 'var(--fw-semibold) var(--fs-xs)/1 var(--font-sans)', letterSpacing: 'normal' }} className={styles.incompleteHint}>
                  <Icon name="triangle-alert" size={14} className={styles.incompleteHintWarnIcon} />
                  <span>{incompleteHint.label}</span>
                  <Icon name="chevron-right" size={14} />
                </ButtonLink>
              )}

              {nextTarget && (
                <ButtonLink variant="primary" style={{ boxShadow: 'none' }} href={nextTarget.href} className={styles.nextButton}>
                  <span>下一步：{nextTarget.label}</span>
                  <Icon name="arrow-right" size={16} />
                </ButtonLink>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
