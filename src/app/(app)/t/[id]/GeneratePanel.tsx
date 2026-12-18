'use client';

import Link from 'next/link';
import { startTransition, useActionState, useRef, useState, useTransition, type ReactNode } from 'react';
import { Button, Callout } from '@/ds';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { buildReorderDivisionConfirm } from '@/lib/confirm-impact';
import { divisionStagesPath, divisionTeamsPath } from '@/lib/divisions/routing';
import { publishedSettingsPolicy } from '@/lib/published-settings';
import { describeStuck, describeUnplacedRounds, type GenerateReadinessView } from '@/lib/stages/generate-readiness';
import {
  FIT_HELP, isResultsBlocked, scheduleAdviceLines, scheduleGenerationConfirm, scheduleGenerationSuccess, schedulePanelModel,
  scheduleRegenerateConfirm, type GenerateConfirm, type ScheduleButton, type ScheduleCommand,
} from '@/lib/stages/generate-panel-model';
import { overflowDetails, scheduleOverflow, type ScheduleDivision, type ScheduleOverview } from '@/lib/stages/schedule-overview';
import { analyzeScheduleFit, type AnalyzeScheduleState } from './generate-actions';
import { moveDivision, type ResourceWriteState } from './resource-actions';
import { generateAllDivisionsV2, regenerateAllDivisionsV2, generateOneDivisionV2, type GenerateDivisionsV2State } from './generate-v2-actions';
import { ScheduleFitDialog, ScheduleRegenerateDialog } from './schedule-step/ScheduleDialogs';
import { ScheduleGenerateButton } from './schedule-step/ScheduleOrder';
import { ScheduleStepView } from './schedule-step/ScheduleStepView';
import { ScheduleInspection } from './schedule-step/ScheduleInspection';
import type { ScheduleInspection as InspectionData, ScheduleViewSelection } from '@/lib/stages/schedule-view-model';
import { scheduleUnplacedRows, type ScheduleEditCounts, type ScheduleEditModel } from '@/lib/stages/schedule-edit-model';
import { BlockedLockedMatches } from './schedule-step/ScheduleEditControls';

const INITIAL: GenerateDivisionsV2State = {
  error: null, savedAt: null, warnings: [], matchCount: 0, generatedDivisionIds: [], renumbered: false, unplaced: [],
  blockedLockedMatches: [],
};
const ANALYZE_INITIAL: AnalyzeScheduleState = { error: null, ranAt: null, analysis: null };
const RESOURCE_INITIAL: ResourceWriteState = { error: null, savedAt: null };

type GenerationRequest = { command: ScheduleCommand; expectedRevision: number };

interface Props {
  tournamentId: string;
  overview: ScheduleOverview;
  selectedId: string | null;
  revision: number;
  isPublished: boolean;
  totalMatchCount: number;
  blockedReason: string | null;
  readiness: GenerateReadinessView;
  editModel?: ScheduleEditModel;
  editCounts: { all: ScheduleEditCounts; byDivision: Record<string, ScheduleEditCounts> };
  schedulePolicy?: ReactNode;
  inspection?: {
    query: ScheduleViewSelection;
    data?: InspectionData;
    draftData?: InspectionData;
    draftVersion?: number;
    draftCount?: number;
    draftNumberChanges?: number;
    chart?: ReactNode;
    print?: ReactNode;
  };
}

export function GeneratePanel({
  tournamentId, overview, selectedId, revision, isPublished, totalMatchCount, blockedReason,
  readiness, editModel, editCounts, schedulePolicy, inspection,
}: Props) {
  const [state, runGeneration, generating] = useActionState(
    async (previous: GenerateDivisionsV2State, { command, expectedRevision }: GenerationRequest) => {
      const data = new FormData();
      data.set('tournamentId', tournamentId);
      data.set('expectedRevision', String(expectedRevision));
      let result: GenerateDivisionsV2State;
      if ('divisionId' in command) {
        data.set('divisionId', command.divisionId);
        result = await generateOneDivisionV2(previous, data);
      } else {
        result = await (command.mode === 'all' ? regenerateAllDivisionsV2 : generateAllDivisionsV2)(previous, data);
      }
      return { ...result, unplaced: scheduleUnplacedRows(result.unplaced) };
    }, INITIAL,
  );
  const [analysisState, runAnalysis, analyzing] = useActionState(analyzeScheduleFit, ANALYZE_INITIAL);
  const [moving, startMove] = useTransition();
  const [confirming, setConfirming] = useState<{ entry: ScheduleButton; spec: GenerateConfirm; revision: number } | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [activeButton, setActiveButton] = useState<ScheduleButton | null>(null);
  const [helpId, setHelpId] = useState<string | null>(null);
  const [confirmMove, setConfirmMove] = useState<{ division: ScheduleDivision; direction: 'up' | 'down'; order: number } | null>(null);
  const moveInFlight = useRef(false);
  const [moveResult, setMoveResult] = useState<ResourceWriteState>(RESOURCE_INITIAL);
  const busy = generating || moving;
  const model = schedulePanelModel(overview, tournamentId, selectedId, { isPublished, busy, blockedReason });
  const base = `/t/${tournamentId}`;
  const generated = model.selected ? model.isGenerated
    : overview.divisions.length > 0 && overview.divisions.every(division => division.generation.state === 'generated');
  const help = overview.divisions.find(division => division.id === helpId) ?? null;
  const analysis = analysisState.analysis?.divisionId === helpId ? analysisState.analysis : null;
  const overflow = analysis ? scheduleOverflow(analysis.diagnosis, overview.days) ?? help?.overflow : help?.overflow;
  const moveSpec = confirmMove && buildReorderDivisionConfirm({
    divisionName: confirmMove.division.name, direction: confirmMove.direction, matchCount: totalMatchCount,
    lockedMatchCount: editCounts.all.lockedMatchCount,
  });
  const reorderDisabled = busy || publishedSettingsPolicy('allocation', isPublished).reorderDisabled;

  function executeGeneration(entry: ScheduleButton, expectedRevision: number) {
    if (entry.disabled || busy || isPublished || isResultsBlocked(blockedReason)) return;
    setConfirming(null);
    setActiveButton(entry);
    startTransition(() => runGeneration({ command: entry.command, expectedRevision }));
  }

  function requestGeneration(entry: ScheduleButton) {
    if (entry.disabled || busy) return;
    setRequestError(null);
    const { command } = entry;
    const counts = 'divisionId' in command ? editCounts.byDivision[command.divisionId] : editCounts.all;
    // The style fixtures use summarized overviews without a live match snapshot.
    const spec = overview.storedMatches !== undefined
      ? scheduleGenerationConfirm(overview, command, editModel?.byId)
      : entry.regenerate ? scheduleRegenerateConfirm(overview, command, {
          adjustedMatchCount: counts?.adjustedUnlockedCount ?? 0, lockedMatchCount: counts?.lockedMatchCount ?? 0,
        }) : null;
    if (typeof spec === 'string') setRequestError(spec);
    else if (spec !== null) setConfirming({ entry, spec, revision });
    else executeGeneration(entry, revision);
  }

  function openHelp(division: ScheduleDivision) {
    setHelpId(division.id);
    const data = new FormData();
    data.set('tournamentId', tournamentId);
    data.set('divisionId', division.id);
    startTransition(() => runAnalysis(data));
  }

  function executeMove(division: ScheduleDivision, order: number) {
    if (reorderDisabled || moveInFlight.current) return;
    moveInFlight.current = true;
    const data = new FormData();
    data.set('tournamentId', tournamentId);
    data.set('revision', String(revision));
    data.set('divisionId', division.id);
    data.set('targetOrder', String(order));
    startMove(async () => {
      try {
        setMoveResult(await moveDivision(RESOURCE_INITIAL, data));
      } catch {
        setMoveResult({ error: '請稍後再試。', savedAt: null });
      } finally {
        setConfirmMove(null);
        moveInFlight.current = false;
      }
    });
  }

  function requestMove(index: number, direction: 'up' | 'down') {
    const division = overview.divisions[index];
    const neighbor = overview.divisions[index + (direction === 'up' ? -1 : 1)];
    if (!division || !neighbor || reorderDisabled) return;
    if (totalMatchCount > 0) setConfirmMove({ division, direction, order: neighbor.divisionOrder });
    else executeMove(division, neighbor.divisionOrder);
  }

  const button = (entry: ScheduleButton, small = false) => <ScheduleGenerateButton entry={entry}
    small={small} onClick={requestGeneration} loading={generating && activeButton?.label === entry.label
      && ('divisionId' in activeButton.command ? 'divisionId' in entry.command && activeButton.command.divisionId === entry.command.divisionId : true)} />;
  const isInspection = inspection !== undefined && inspection.query.view !== 'summary';
  const shownReadiness = isInspection ? [] : readiness.divisions.filter(division => selectedId === null || division.id === selectedId);
  const generationError = requestError ?? state.error
    ?? (isInspection ? null : isResultsBlocked(blockedReason) ? blockedReason : overview.error);
  const feedback = <>
    {isPublished && <Callout tone="info" title="已發布，設定已鎖定"
      body="發布後無法重新產生賽程。" />}
    {!generating && !isPublished && !requestError && state.blockedLockedMatches.length > 0 &&
      <BlockedLockedMatches matches={state.blockedLockedMatches} conflictMessages={state.conflictMessages} />}
    {!generating && !isPublished && generationError && (requestError || state.blockedLockedMatches.length === 0) && <Callout tone="danger"
      title="無法產生賽程" body={!requestError && state.conflictMessages?.length
        ? <ul>{state.conflictMessages.map((message) => <li key={message}>{message}</li>)}</ul>
        : generationError} />}
    {!generating && !requestError && state.savedAt !== null && state.error === null && <Callout tone="success"
      title={scheduleGenerationSuccess(overview.divisions, state.generatedDivisionIds, state.matchCount)} />}
    {!generating && state.unplaced.map(entry => {
      const division = overview.divisions.find(row => row.id === entry.divisionId);
      return <Callout key={entry.divisionId} tone="warning" title={`${entry.divisionName}有 ${entry.unplaced} 場排不進比賽時間`}
        body={describeUnplacedRounds(entry.rounds).map(line => <div key={line}>{line}</div>)}
        action={division && <Button type="button" size="sm" variant="secondary" onClick={() => openHelp(division)}>{FIT_HELP}</Button>} />;
    })}
    {!generating && state.warnings.map((warning, index) =>
      <Callout key={`${index}:${warning}`} tone="warning" title={warning} />)}
    {shownReadiness.filter(division => division.generation.state === 'unready' || division.generation.checksFailed).map(division =>
      <Callout key={division.id} tone="warning" title={`${division.name}未完成`} body={<ul>
        {division.checks.filter(check => check.key !== 'time' && check.state === 'warn').map(check => <li key={check.key}>
          {check.value} {check.linkLabel && <Link href={check.target === 'teams' ? divisionTeamsPath(tournamentId, division.id)
            : check.target === 'stages' ? divisionStagesPath(tournamentId, division.id)
              : `${base}?step=divisions&d=${overview.divisions.find(row => row.id === division.id)?.divisionOrder ?? ''}`}>{check.linkLabel}</Link>}
        </li>)}
      </ul>} />)}
  </>;

  return <>
    {inspection && inspection.query.view !== 'summary' ? <ScheduleInspection
      tournamentId={tournamentId} name={model.selected?.name ?? '全部組別'}
      count={model.selected?.matchCount ?? overview.matchCount}
      query={{ ...inspection.query, view: inspection.query.view }} days={overview.days}
      data={inspection.data} draftData={inspection.draftData} draftVersion={inspection.draftVersion} draftCount={inspection.draftCount}
      draftNumberChanges={inspection.draftNumberChanges}
      chart={inspection.chart} print={inspection.print} feedback={feedback}
      generated={generated} editModel={editModel} editRevision={revision} editDisabled={busy}
      isPublished={isPublished} footer={generated ? {
        status: model.footer, href: model.next?.href ?? `${base}/publish`, label: model.next?.label ?? '發布',
      } : undefined}
      empty={model.selected?.fit === 'unplaced' ? '排不進' : '尚未產生'}
      regenerate={model.regenerate && !model.selected && button(model.regenerate, true)}
      regenerateDivision={model.regenerate && model.selected && inspection.query.view !== 'bracket' && button(model.regenerate)} /> :
    <ScheduleStepView showAllTabs tournamentId={tournamentId} overview={overview} model={model} policy={schedulePolicy}
      feedback={feedback} busy={busy} reorderDisabled={reorderDisabled}
      reorderNotice={<>
        {moveResult.error && <Callout tone="danger" title="無法修改組別先後" body={moveResult.error} />}
        {moveResult.notice && <span role="status">{moveResult.notice}</span>}
      </>} onHelp={openHelp} onMove={requestMove} renderButton={button} renderRowButton={entry => button(entry, true)} />}
    <ScheduleRegenerateDialog spec={confirming?.spec ?? null} close={() => setConfirming(null)}
      confirm={() => { if (confirming) executeGeneration(confirming.entry, confirming.revision); }} />
    <ConfirmDialog variant="sheet" nativeCheckbox open={moveSpec !== null} level={1} title={moveSpec?.title ?? ''}
      impacts={moveSpec?.impacts} confirmLabel={moveSpec?.confirmLabel ?? ''} busy={moving}
      onClose={() => { if (!moveInFlight.current) setConfirmMove(null); }} onConfirm={() => {
        if (confirmMove) executeMove(confirmMove.division, confirmMove.order);
      }} />
    <ScheduleFitDialog division={help} details={overflow ? overflowDetails(overflow) : []} pending={analyzing}
      error={analyzing ? null : analysisState.error}
      reasons={help && analysis ? describeStuck(analysis, overview.days.map(day => day.date)) : []}
      advice={help && analysis ? scheduleAdviceLines(tournamentId, help, analysis.advice, selectedId === null) : []}
      close={() => setHelpId(null)} />
  </>;
}
