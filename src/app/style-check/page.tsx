'use client';

/**
 * Design-system smoke page. Renders every 5071 component in light mode so
 * regressions in the token/theme wiring are visible at a glance. Not linked
 * from the app; reach it directly at /style-check.
 */

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Page, PageHeader, Section, Stack } from '@/components/layout';
import { FormatSummary } from '@/components/FormatSummary';
import { BracketTree, type BracketMatchNode } from '@/components/BracketTree';
import { ScheduleGrid } from '@/components/ScheduleGrid';
import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { UNKNOWN_SCORE_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { ScheduleScoreControl } from '@/app/(app)/t/[id]/schedule/ScheduleScoreControl';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { FinalPlacementsBlock } from '@/app/(app)/t/[id]/standings/FinalPlacementsBlock';
import { PublishShareActions } from '@/app/(app)/PublishShareActions';
import { BoardTabs } from '@/app/p/[slug]/BoardTabs';
import { PublicNowNext } from '@/app/p/[slug]/PublicNowNext';
import '@/app/(app)/t/[id]/schedule/print.css';
import {
  Avatar,
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  Field,
  Icon,
  IconButton,
  Input,
  ListItem,
  Logo,
  ProgressRing,
  Radio,
  SegmentedControl,
  Select,
  StatTile,
  Switch,
  Tabs,
  Tag,
} from '@/ds';
import { defaultStageConfig } from '@/lib/stages/config';
import type { EventSchedule } from '@/lib/divisions/types';
import type { StagePlanItem } from '@/lib/stages/stage-plan';
import { buildTournamentSummary } from '@/lib/stages/summary';
import type { StageRecord } from '@/lib/stages/types';

const STAGE_PLAN_SPECIMEN: StagePlanItem[] = [
  {
    clientKey: '00000000-0000-4000-8000-000000000101',
    existingStageId: '00000000-0000-4000-8000-000000000101',
    name: '預賽',
    config: { ...defaultStageConfig('round_robin'), advanceCount: 4 },
  },
  {
    clientKey: '00000000-0000-4000-8000-000000000102',
    existingStageId: '00000000-0000-4000-8000-000000000102',
    name: '決賽',
    config: { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null },
  },
];

const FORMAT_SUMMARY_SPECIMEN = buildTournamentSummary(
  STAGE_PLAN_SPECIMEN.map(
    (stage, index): StageRecord => ({
      id: stage.clientKey,
      divisionId: '00000000-0000-4000-8000-000000000002',
      stageOrder: index + 1,
      name: stage.name,
      format: stage.config.format,
      config: stage.config,
      status: 'active',
    }),
  ),
);

const PUBLIC_SCHEDULE_SPECIMEN: EventSchedule = {
  days: [
    {
      id: 'public-day-1',
      date: '2026-09-22',
      dayOrder: 1,
      startMinute: 540,
      endMinute: 1080,
      breaks: [],
    },
  ],
  courts: [
    { id: 'public-court-1', courtNo: 1, name: null },
    { id: 'public-court-2', courtNo: 2, name: null },
  ],
  divisions: [
    {
      id: 'public-division-1',
      divisionOrder: 1,
      name: '公開組',
      courtNos: [1, 2],
      dayIndexes: [0],
      dayWindows: [
        { eventDayId: 'public-day-1', startMinute: 540, endMinute: 720 },
        { eventDayId: 'public-day-1', startMinute: 780, endMinute: 1080 },
      ],
    },
  ],
};

function publicMatchView(
  id: string,
  overrides: Partial<MatchView>,
): MatchView {
  return {
    id,
    ref: `public-stage:${id}`,
    stageId: 'public-stage',
    matchKey: id,
    stageName: '決賽',
    matchNo: 18,
    matchNoLabel: '場次 18',
    divisionOrder: 1,
    divisionName: '公開組',
    divisionLabel: '組別 1 · 公開組',
    roundNo: 1,
    label: '第 1 輪第 1 場',
    fullLabel: '決賽 · 第 1 輪第 1 場',
    teamA: '北區紅隊',
    teamB: '南區藍隊',
    byeLine: '輪空，直接晉級',
    status: '未開始',
    statusTone: 'neutral',
    availability: { kind: 'ready' },
    scoreEntry: {
      teamAId: 'public-team-a',
      teamBId: 'public-team-b',
      mode: 'timed',
      pointsToWin: 13,
      endsLimit: 0,
      scoreA: null,
      scoreB: null,
      endScores: null,
      status: 'pending',
    },
    conditional: false,
    reserved: false,
    conflicted: false,
    walkover: false,
    court: 1,
    minute: 540,
    timeLabel: '09:00',
    actualClock: null,
    timing: null,
    overdueWindow: null,
    startTime: '09:00',
    exactTime: true,
    ...overrides,
  };
}

const PUBLIC_NOW_SPECIMEN = publicMatchView('public-now', {
  status: '7 : 4',
  statusTone: 'info',
  scoreEntry: {
    teamAId: 'public-team-a',
    teamBId: 'public-team-b',
    mode: 'timed',
    pointsToWin: 13,
    endsLimit: 0,
    scoreA: 7,
    scoreB: 4,
    endScores: null,
    status: 'playing',
  },
});

const PUBLIC_NEXT_SPECIMEN = publicMatchView('public-next', {
  label: '第 1 輪第 2 場',
  fullLabel: '決賽 · 第 1 輪第 2 場',
  teamA: '東區黃隊',
  teamB: '西區綠隊',
  court: 2,
  minute: 580,
  timeLabel: '約 09:40',
  startTime: '09:40',
  exactTime: false,
});

function bracketSpecimen(decided: boolean): BracketMatchNode[] {
  return [
    {
      key: 'se:r1:m1',
      matchNo: 18,
      a: { name: '北區紅隊', score: decided ? 13 : 7, won: true, empty: false },
      b: { name: '南區藍隊', score: decided ? 5 : 4, won: false, empty: false },
      conditional: false,
      highlighted: true,
    },
    {
      key: 'se:r1:m2',
      matchNo: 19,
      a: { name: '東區黃隊', score: decided ? 13 : null, won: decided, empty: false },
      b: { name: '西區綠隊', score: decided ? 9 : null, won: false, empty: false },
      conditional: false,
      highlighted: decided,
    },
    {
      key: 'se:r2:m1',
      matchNo: 20,
      a: { name: decided ? '北區紅隊' : '待定', score: decided ? 13 : null, won: decided, empty: !decided },
      b: { name: decided ? '東區黃隊' : '待定', score: decided ? 8 : null, won: false, empty: !decided },
      conditional: false,
      highlighted: decided,
    },
  ];
}

async function previewUnknownScore() {
  return { error: UNKNOWN_SCORE_ERROR, savedAt: null };
}

function PublicMobileSpecimen() {
  const searchParams = useSearchParams();
  const requestedView = searchParams.get('view');
  const view =
    requestedView === 'bracket' || requestedView === 'standings'
      ? requestedView
      : 'schedule';
  const divisionSelected = searchParams.get('d') === '1';

  return (
    <Section
      id="public-mobile-specimen"
      title="Phase 4 · Public mobile"
      description="以真實公開頁元件檢查現場焦點、URL-driven tabs、44 像素 filters 與 mobile-first 排版；資料完全為本機 synthetic specimen。"
    >
      <Stack gap={6}>
        <PublicNowNext
          now={[PUBLIC_NOW_SPECIMEN]}
          next={[PUBLIC_NEXT_SPECIMEN]}
        />
        <BoardTabs
          basePath="/style-check"
          schedule={PUBLIC_SCHEDULE_SPECIMEN}
          selection={{
            view,
            divisionOrder: divisionSelected ? 1 : null,
            divisionId: divisionSelected ? 'public-division-1' : null,
            dayOrder: 1,
            dayIndex: 0,
          }}
          resultsLabel="積分榜"
          schedulePanel={<Card>完整賽程會顯示在這裡。</Card>}
          bracketPanel={<Card>賽程圖會顯示在這裡。</Card>}
          standingsPanel={<Card>積分榜會顯示在這裡。</Card>}
        />
      </Stack>
    </Section>
  );
}

export default function StyleCheckPage() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [checked, setChecked] = useState(true);
  const [radio, setRadio] = useState('swiss');
  const [toggle, setToggle] = useState(true);
  const [plannerLocked, setPlannerLocked] = useState(false);
  const [championDecided, setChampionDecided] = useState(false);
  const [tab, setTab] = useState('schedule');
  const [segment, setSegment] = useState('grid');

  return (
    <Page>
      <Stack gap={4} align="start">
        <Logo variant="horizontal" tone="ink" height={32} />
        <PageHeader
          title="設計系統檢查"
          meta="LIGHT THEME · PRODUCT LAYOUT"
          description="淺色模式下的全部 5071 元件與產品版面 primitives。"
        />
      </Stack>

      <Section title="Buttons">
        <Stack direction="row" gap={4} align="start" wrap>
          <Button variant="primary">主要動作</Button>
          <Button variant="secondary">次要</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">刪除</Button>
          <Button variant="primary" iconLeft="play" uppercase>
            開始計分
          </Button>
          <Button variant="primary" loading>
            產生中
          </Button>
          <Button variant="primary" disabled>
            停用
          </Button>
          <IconButton icon="plus" aria-label="新增" />
          <IconButton icon="minus" variant="secondary" aria-label="減少" />
          <IconButton icon="settings" variant="ghost" round aria-label="設定" />
        </Stack>
      </Section>

      <Section title="Badges / Tags / Icons">
        <Stack direction="row" gap={4} align="center" wrap>
          <Badge tone="accent">進行中</Badge>
          <Badge tone="neutral">未開始</Badge>
          <Badge tone="success">已完成</Badge>
          <Badge tone="warning">預估時間</Badge>
          <Badge tone="danger">衝突</Badge>
          <Badge tone="info" variant="outline">
            瑞士制
          </Badge>
          <Tag icon="users">12 隊</Tag>
          <Tag selected>已選</Tag>
          <Tag onDismiss={() => {}}>可移除</Tag>
          <Icon name="trophy" size={24} />
          <Icon name="calendar-days" size={24} />
          <Icon name="map-pin" size={24} />
        </Stack>
      </Section>

      <Section title="Data">
        <Stack direction="row" gap={4} align="start" wrap>
          <StatTile value="12" label="隊伍" icon="users" />
          <StatTile value="45" unit="min" label="單場時間" />
          <StatTile value="3" label="場地" delta="+1" deltaTone="success" />
          <ProgressRing value={62} label="07:29" sublabel="第 3 局" />
          <Avatar name="風松君" />
          <Avatar name="海葉君" ring status="online" />
          <Card padding="var(--space-5)" style={{ minWidth: 260 }}>
            <h3 style={{ font: 'var(--text-h3)' }}>預賽 A 組</h3>
            <p style={{ color: 'var(--text-muted)', marginTop: 'var(--space-2)' }}>
              分組循環 · 取前 2 名晉級
            </p>
          </Card>
          <Card elevated interactive padding="var(--space-5)" style={{ minWidth: 260 }}>
            <ListItem title="第 1 輪 · 場地 3" meta="10:30 · 紅隊 vs 藍隊" trailing={<Badge tone="accent">進行中</Badge>} />
            <ListItem title="第 1 輪 · 場地 2" meta="10:30 · 黃隊 vs 綠隊" chevron />
          </Card>
        </Stack>
      </Section>

      <Section title="Forms">
        <Stack gap={4}>
          <Field label="賽事名稱" hint="會顯示在公開頁與列印表頭">
            <Input placeholder="2026 全國法式滾球錦標賽" />
          </Field>
          <Field label="場地數量" error="必須是 1 以上的整數">
            <Input type="number" defaultValue={0} invalid />
          </Field>
          <Field label="預賽賽制">
            <Select
              options={[
                { value: 'swiss', label: '瑞士制' },
                { value: 'round_robin', label: '分組循環' },
                { value: 'single_elim', label: '單敗淘汰' },
                { value: 'double_elim', label: '雙敗淘汰' },
              ]}
            />
          </Field>
          <Checkbox checked={checked} onChange={setChecked} label="公開此賽事" />
          <Stack direction="row" gap={4} wrap>
            <Radio name="mode" value="swiss" checked={radio === 'swiss'} onChange={setRadio} label="限時" />
            <Radio name="mode" value="ends" checked={radio === 'ends'} onChange={setRadio} label="限局" />
            <Radio name="mode" value="open" checked={radio === 'open'} onChange={setRadio} label="不限時" />
          </Stack>
          <Stack direction="row" gap={3} align="center">
            <Switch checked={toggle} onChange={setToggle} />
            <span style={{ color: 'var(--text-muted)' }}>敗部復活賽</span>
          </Stack>
        </Stack>
      </Section>

      <Section title="Navigation">
        <Stack gap={5}>
          <Tabs
            items={[
              { value: 'schedule', label: '賽程表', icon: 'calendar-days' },
              { value: 'bracket', label: '賽程圖', icon: 'git-fork' },
              { value: 'standings', label: '積分榜', icon: 'trophy' },
            ]}
            value={tab}
            onChange={setTab}
          />
          <SegmentedControl
            options={[
              { value: 'grid', label: '網格' },
              { value: 'list', label: '條列' },
            ]}
            value={segment}
            onChange={setSegment}
          />
        </Stack>
      </Section>

      <Section title="Feedback">
        <Stack direction="row" gap={4} align="start" wrap>
          <Button variant="secondary" onClick={() => setDialogOpen(true)}>
            開啟對話框
          </Button>
          <Dialog
            open={dialogOpen}
            onClose={() => setDialogOpen(false)}
            title="重新產生已排好的組別？"
            footer={
              <>
                <Button variant="ghost" onClick={() => setDialogOpen(false)}>
                  取消
                </Button>
                <Button variant="danger" onClick={() => setDialogOpen(false)}>
                  重新產生
                </Button>
              </>
            }
          >
            <p style={{ color: 'var(--text-muted)' }}>
              已排好的組別也會重排、場次號重新計算；未就緒的組別不受影響。
            </p>
          </Dialog>
        </Stack>
      </Section>

      <Suspense fallback={<Card>載入公開頁 specimen…</Card>}>
        <PublicMobileSpecimen />
      </Suspense>

      <Section
        id="public-share-specimen"
        title="Phase 4 · Public sharing"
        description="以真實分享元件檢查 canonical link、QR 放大對話框與 SVG 下載；slug 與賽事名稱為本機 synthetic specimen。"
      >
        <PublishShareActions
          isPublic
          name="2026 公開示範賽"
          slug="public-demo-2026"
        />
      </Section>

      <Section
        id="champion-endpoint-specimen"
        title="Phase 3 · Champion endpoint"
        description="檢查賽程圖的第一名終點、待定／完成狀態，以及寬版圖在自身容器內捲動。"
      >
        <Stack gap={5}>
          <Stack direction="row" gap={3} align="center">
            <Switch checked={championDecided} onChange={setChampionDecided} />
            <span style={{ color: 'var(--text-muted)' }}>模擬冠軍已決定</span>
          </Stack>
          <BracketTree
            matches={bracketSpecimen(championDecided)}
            caption="決賽賽程圖"
            champion={{
              sourceKey: 'se:r2:m1',
              name: championDecided ? '北區紅隊' : null,
            }}
          />
          <FinalPlacementsBlock
            stageName="決賽"
            stageId="style-check-final"
            scope={4}
            placements={{
              scope: 4,
              complete: championDecided,
              placements: [
                {
                  rank: 1,
                  teamId: championDecided ? 'red' : null,
                  decidedBy: championDecided ? 'se:r2:m1' : null,
                },
                {
                  rank: 2,
                  teamId: championDecided ? 'yellow' : null,
                  decidedBy: championDecided ? 'se:r2:m1' : null,
                },
                {
                  rank: 3,
                  teamId: championDecided ? 'blue' : null,
                  decidedBy: championDecided ? 'pl:p3-4' : null,
                },
                {
                  rank: 4,
                  teamId: championDecided ? 'green' : null,
                  decidedBy: championDecided ? 'pl:p3-4' : null,
                },
              ],
            }}
            teamNames={new Map([
              ['red', '北區紅隊'],
              ['yellow', '東區黃隊'],
              ['blue', '南區藍隊'],
              ['green', '西區綠隊'],
            ])}
            outstanding={championDecided ? 0 : 2}
            pendingMatchLabels={championDecided ? [] : ['季軍賽']}
          />
        </Stack>
      </Section>

      <Section
        title="Phase 3 · Stage plan"
        description="未登入也能檢查完整規劃、草稿卡片、responsive flow 與既有賽程鎖定狀態；此 specimen 不送出儲存。"
      >
        <Stack gap={5}>
          <Stack direction="row" gap={3} align="center">
            <Switch checked={plannerLocked} onChange={setPlannerLocked} />
            <span style={{ color: 'var(--text-muted)' }}>模擬已有賽程（唯讀鎖定）</span>
          </Stack>
          <StagePlanEditor
            tournamentId="00000000-0000-4000-8000-000000000001"
            divisionId="00000000-0000-4000-8000-000000000002"
            divisionName="公開組"
            rosterCount={8}
            expectedRevision={12}
            initialStages={STAGE_PLAN_SPECIMEN}
            locked={plannerLocked}
            previewOnly
          />
        </Stack>
      </Section>

      <Section
        id="format-summary-specimen"
        title="Phase 3 · Format summary"
        description="檢查賽制摘要卡片、數字層級、窄版 definition list 與列印內容的一致性。"
      >
        <FormatSummary summary={FORMAT_SUMMARY_SPECIMEN} />
      </Section>

      <Section
        title="Phase 2 · Results"
        description="未登入也能檢查賽程與最終比分在桌面、手機版面，以及賽程列印規則。"
      >
        <Stack gap={6}>
          <div className="schedule-page">
            <ScheduleGrid
              courts={[1, 2]}
              rows={[
                {
                  minute: 570,
                  label: '09:30',
                  cells: [
                    [{
                      id: 'preview-ready',
                      label: 'A 組 · 第 1 輪',
                      teamA: '北區紅隊伍名稱較長',
                      teamB: '南區藍隊伍名稱較長',
                      status: '未開始',
                      statusTone: 'neutral',
                      conditional: false,
                      conflicted: false,
                      divisionLabel: '公開組',
                      action: <span className="no-print"><Button variant="secondary" size="lg">登錄結果</Button></span>,
                    }],
                    [{
                      id: 'preview-waiting',
                      label: '勝部 · 第 2 輪 第 1 場',
                      teamA: '待定',
                      teamB: '待定',
                      status: '等待結果',
                      statusTone: 'warning',
                      statusDetail: '等待「第 1 輪 第 1 場」結果',
                      conditional: false,
                      conflicted: false,
                      divisionLabel: '公開組',
                      action: (
                        <ScheduleScoreControl
                          tournamentId="00000000-0000-4000-8000-000000000001"
                          availability={{
                            kind: 'waiting',
                            reason: '等待前一階段尚未完成的十場比賽結果。',
                            dependencies: Array.from({ length: 10 }, (_unused, index) => ({
                              matchRef: `preview-stage\u0000se:r1:m${index + 1}`,
                              stageId: 'preview-stage',
                              matchKey: `se:r1:m${index + 1}`,
                              label: `預賽 · 第 1 輪 第 ${index + 1} 場`,
                            })),
                          }}
                          scoreCardProps={null}
                        />
                      ),
                    }],
                  ],
                },
              ]}
            />
          </div>

          <ScheduleScoreControl
            tournamentId="00000000-0000-4000-8000-000000000001"
            availability={{ kind: 'ready' }}
            scoreCardProps={{
              tournamentId: '00000000-0000-4000-8000-000000000001',
              matchId: '00000000-0000-4000-8000-000000000006',
              expectedRevision: 1,
              stageId: '00000000-0000-4000-8000-000000000003',
              matchKey: 'se:r1:m2',
              teamAId: '00000000-0000-4000-8000-000000000004',
              teamBId: '00000000-0000-4000-8000-000000000005',
              fullLabel: '決賽 · 第 1 輪 第 2 場',
              meta: '11:00 · 場地 1',
              teamA: '東區黃隊',
              teamB: '西區綠隊',
              mode: 'open',
              pointsToWin: 13,
              endsLimit: 0,
              scoreA: null,
              scoreB: null,
              endScores: null,
              status: 'pending',
              conditional: false,
              next: false,
              submitAction: previewUnknownScore,
            }}
          />
        </Stack>
      </Section>
    </Page>
  );
}
