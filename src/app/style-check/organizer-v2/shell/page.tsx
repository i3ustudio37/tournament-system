'use client';

/**
 * Organizer Setup v2 Shell Specimen Page (S02).
 * Route: /style-check/organizer-v2/shell
 * Renders synthetic placeholder data for boards 449, 450, 451, 455, 456, 457, 505, and 0-division state.
 */

import { Suspense, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Badge, Button, Icon, Tooltip } from '@/ds';
import { FlowActionBar, FlowNextLink } from '@/components/FlowActionBar';
import { DivisionRail } from '@/app/(app)/t/[id]/DivisionRail';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import { OverviewDrawerContent } from '@/app/(app)/t/[id]/SetupOverviewDrawer';
import shellStyles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import {
  buildOrganizerFlow,
  type OrganizerFlowSnapshot,
} from '@/lib/organizer-flow';
import styles from './shell.module.css';

const TOURNAMENT_ID = '00000000-0000-4000-8000-000000000449';
const DIV_OPEN = '00000000-0000-4000-8000-000000000001';
const DIV_ALL_AGE = '00000000-0000-4000-8000-000000000002';
const DIV_U13 = '00000000-0000-4000-8000-000000000003';

const BASE_DIVISIONS: OrganizerFlowSnapshot['divisions'] = [
  {
    id: DIV_OPEN,
    divisionOrder: 1,
    name: '公開組',
    teamCount: 32,
    stageCount: 2,
    matchCount: 0,
    completedMatchCount: 0,
    resourcesReady: true,
    scheduleGenerated: false,
    stageSummary: '雙敗 8 組取 2 → 單敗 16 強',
    drawState: 'drawn',
    estimatedMatchCount: 55,
    fitOk: true,
    scheduleSummary: '12/12 08:00 – 12/13 15:10',
  },
  {
    id: DIV_ALL_AGE,
    divisionOrder: 2,
    name: '全齡組',
    teamCount: 28,
    stageCount: 2,
    matchCount: 0,
    completedMatchCount: 0,
    resourcesReady: true,
    scheduleGenerated: false,
    stageSummary: '雙敗 8 組取 2 → 單敗 16 強',
    drawState: 'none',
    estimatedMatchCount: 55,
    fitOk: true,
    scheduleSummary: '12/12 08:00 – 12/13 16:20',
  },
  {
    id: DIV_U13,
    divisionOrder: 3,
    name: 'U13',
    teamCount: 0,
    stageCount: 1,
    matchCount: 0,
    completedMatchCount: 0,
    resourcesReady: true,
    scheduleGenerated: false,
    stageSummary: '循環 4 組取 2 → 單敗 8 強',
    drawState: 'none',
    estimatedMatchCount: 19,
    fitOk: true,
    scheduleSummary: '12/12 08:00 – 12/12 15:30',
  },
];

const SNAPSHOT_TEAMS: OrganizerFlowSnapshot = {
  tournamentId: TOURNAMENT_ID,
  isPublic: false,
  eventDayCount: 2,
  courtCount: 8,
  matchCount: 0,
  completedMatchCount: 0,
  days: [
    { date: '2026-12-12', startMinute: 480, endMinute: 1020, breaks: [{ startMinute: 720, durationMinutes: 60 }] },
    { date: '2026-12-13', startMinute: 480, endMinute: 1020, breaks: [{ startMinute: 720, durationMinutes: 60 }] },
  ],
  divisions: BASE_DIVISIONS,
};

const SNAPSHOT_SCHEDULE_ALL_DONE: OrganizerFlowSnapshot = {
  ...SNAPSHOT_TEAMS,
  matchCount: 129,
  divisions: BASE_DIVISIONS.map((div, index) => ({
    ...div,
    teamCount: index === 2 ? 12 : div.teamCount,
    matchCount: index === 2 ? 19 : 55,
    scheduleGenerated: true,
    drawState: 'drawn',
  })),
};

const SNAPSHOT_EMPTY_DIVISIONS: OrganizerFlowSnapshot = {
  tournamentId: TOURNAMENT_ID,
  isPublic: false,
  eventDayCount: 2,
  courtCount: 8,
  matchCount: 0,
  completedMatchCount: 0,
  days: SNAPSHOT_TEAMS.days,
  divisions: [],
};

function SpecimenHeader({ compact = false, status = '草稿' }: { compact?: boolean; status?: string }) {
  return (
    <header className={`${shellStyles.orgHeader}${compact ? ` ${styles.frameCompactHeader}` : ''}`}>
      <span className={shellStyles.productLink}>
        <span
          style={{
            width: 40,
            height: 40,
            borderRadius: 'var(--radius-md)',
            background: 'var(--n-900)',
            color: 'var(--on-accent)',
            display: 'grid',
            placeItems: 'center',
            fontWeight: 800,
          }}
          aria-hidden="true"
        >
          5
        </span>
        {!compact && (
          <span style={{ marginLeft: 8, fontWeight: 600, fontSize: 14 }}>賽事資訊</span>
        )}
      </span>
      <div className={shellStyles.identity}>
        <h2 className={shellStyles.name}>2026 星芽盃</h2>
        <div className={shellStyles.meta}>
          <span className={shellStyles.metaItem}>
            <Icon name="calendar" size={14} />12/12（六）、12/13（日）
          </span>
          <span className={shellStyles.metaItem}>
            <Icon name="users" size={14} />76 隊
          </span>
          <Badge tone={status === '已發布' ? 'success' : 'neutral'} variant="soft" size="sm">
            {status}
          </Badge>
        </div>
      </div>
      <div className={shellStyles.account}>
        <span className={shellStyles.accountLink}>
          <Icon name="arrow-left" size={16} />
          {!compact && <span>回賽事列表</span>}
        </span>
        <span className={shellStyles.accountLink} aria-label="深色模式">
          <Icon name="moon" size={16} />
        </span>
        <span className={shellStyles.signOut}>
          <Icon name="log-out" size={16} />
          {!compact && <span>登出</span>}
        </span>
      </div>
    </header>
  );
}

function BoardFrame({
  code,
  title,
  narrow = false,
  children,
}: {
  code: string;
  title: string;
  narrow?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={styles.boardSection} aria-label={`${code} ${title}`}>
      <div className={styles.boardHeading}>
        <Badge tone="neutral" variant="outline" size="sm">{code}</Badge>
        <h2>{title}</h2>
      </div>
      <div className={`${styles.frame}${narrow ? ` ${styles.frameNarrow}` : ''}`}>
        {children}
      </div>
    </section>
  );
}

function Case449() {
  const skippedSteps = buildOrganizerFlow({
    ...SNAPSHOT_TEAMS,
    divisions: BASE_DIVISIONS.map((d, i) => ({
      ...d,
      stageCount: i === 0 ? 1 : 0,
    })),
  }, DIV_OPEN);

  const publishedSteps = buildOrganizerFlow({
    ...SNAPSHOT_SCHEDULE_ALL_DONE,
    isPublic: true,
  }, DIV_OPEN);

  return (
    <BoardFrame code="449" title="步驟列：6 步狀態與三種連線（實線／紅虛線／灰線）">
      <div className={shellStyles.chrome}>
        <SpecimenHeader />
        <FlowNavigation
          steps={buildOrganizerFlow(SNAPSHOT_TEAMS, DIV_ALL_AGE)}
          active="teams"
          onBlocked={() => {}}
          onToggleOverview={() => {}}
        />
      </div>
      <div className={styles.stepperGrid}>
        <div className={styles.stepperTile}>
          <span className={styles.stepperTileCap}>一般進行中（隊伍 2／3 組）</span>
          <Badge tone="neutral" variant="soft" size="sm">active = teams</Badge>
        </div>
        <div className={styles.stepperTile}>
          <span className={styles.stepperTileCap}>未完成部分（圓環進度）</span>
          <Badge tone="accent" variant="soft" size="sm">2／3 組</Badge>
        </div>
        <div className={styles.stepperTile}>
          <span className={styles.stepperTileCap}>紅底白勾（已完成）</span>
          <Badge tone="success" variant="soft" size="sm">全組完成</Badge>
        </div>
      </div>
      <div className={styles.stepperRows}>
        <div className={styles.stepperRowBox}>
          <div className={styles.stepperRowCap}>略過未完成步驟前進到「賽程」（紅色虛線）</div>
          <div className={shellStyles.chrome}>
            <FlowNavigation steps={skippedSteps} active="generate" onBlocked={() => {}} />
          </div>
        </div>
        <div className={styles.stepperRowBox}>
          <div className={styles.stepperRowCap}>全部完成並已發布</div>
          <div className={shellStyles.chrome}>
            <FlowNavigation steps={publishedSteps} active="publish" onBlocked={() => {}} />
          </div>
        </div>
      </div>
    </BoardFrame>
  );
}

function Case450() {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <BoardFrame code="450" title="隊伍：左清單展開 ＋ 右側灰色占位">
      <div className={shellStyles.chrome}>
        <SpecimenHeader />
        <FlowNavigation
          steps={buildOrganizerFlow(SNAPSHOT_TEAMS, DIV_ALL_AGE)}
          active="teams"
          onBlocked={() => {}}
          onToggleOverview={() => {}}
        />
      </div>
      <div className={shellStyles.workspaceSplit}>
        <DivisionRail
          scope="teams"
          snapshot={SNAPSHOT_TEAMS}
          currentDivisionId={DIV_ALL_AGE}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((v) => !v)}
        />
        <div className={styles.rightPlaceholder}>
          <div className={styles.rightHeader}>
            <h3>全齡組</h3>
            <span className={styles.rightHeaderCount}>28 隊</span>
          </div>
          <div className={styles.greyBox}>右側內容占位（沿用既有隊伍名單）</div>
          <FlowActionBar
            status="已自動儲存"
            actions={<FlowNextLink href="#" label="U13" />}
          />
        </div>
      </div>
    </BoardFrame>
  );
}

function Case451() {
  return (
    <BoardFrame code="451" title="隊伍：選到 0 隊組別（U13）">
      <div className={shellStyles.chrome}>
        <SpecimenHeader />
        <FlowNavigation
          steps={buildOrganizerFlow(SNAPSHOT_TEAMS, DIV_U13)}
          active="teams"
          onBlocked={() => {}}
          onToggleOverview={() => {}}
        />
      </div>
      <div className={shellStyles.workspaceSplit}>
        <DivisionRail
          scope="teams"
          snapshot={SNAPSHOT_TEAMS}
          currentDivisionId={DIV_U13}
          collapsed={false}
          onToggleCollapse={() => {}}
        />
        <div className={styles.rightPlaceholder}>
          <div className={styles.rightHeader}>
            <h3>U13</h3>
            <span className={styles.rightHeaderCount}>0 隊</span>
          </div>
          <div className={styles.greyBox}>右側內容占位（0 隊空狀態）</div>
          <FlowActionBar
            status="已自動儲存"
            actions={<FlowNextLink href="#" label="賽制" />}
          />
        </div>
      </div>
    </BoardFrame>
  );
}

function Case455() {
  return (
    <BoardFrame code="455" title="設定總覽開啟（入口維持可見，賽程未產生顯示「尚未產生」）">
      <div className={shellStyles.chrome}>
        <SpecimenHeader />
        <FlowNavigation
          steps={buildOrganizerFlow(SNAPSHOT_TEAMS, DIV_ALL_AGE)}
          active="teams"
          onBlocked={() => {}}
          overviewOpen
          onToggleOverview={() => {}}
        />
      </div>
      <div className={styles.drawerStage}>
        <div className={shellStyles.workspaceSplit}>
          <DivisionRail
            scope="teams"
            snapshot={SNAPSHOT_TEAMS}
            currentDivisionId={DIV_ALL_AGE}
            collapsed={false}
            onToggleCollapse={() => {}}
          />
          <div className={styles.rightPlaceholder}>
            <div className={styles.greyBox}>背景工作區占位</div>
          </div>
        </div>
        <div className={styles.drawerScrim}>
          <aside className={styles.drawerPanel} aria-label="設定總覽">
            <div className={styles.drawerHead}>
              <h3>設定總覽</h3>
              <span className={styles.drawerClose} aria-hidden="true"><Icon name="x" size={20} /></span>
            </div>
            <div className={styles.drawerBody}>
              <OverviewDrawerContent snapshot={{
                ...SNAPSHOT_TEAMS,
                divisions: SNAPSHOT_TEAMS.divisions.map((division) => ({
                  ...division,
                  rosterConfirmed: division.id === DIV_OPEN,
                })),
              }} />
            </div>
          </aside>
        </div>
      </div>
    </BoardFrame>
  );
}

function Case456() {
  return (
    <BoardFrame code="456" title="1024 寬：隊伍頁左清單維持展開、頁首文字收簡" narrow>
      <div className={shellStyles.chrome}>
        <SpecimenHeader compact />
        <FlowNavigation
          steps={buildOrganizerFlow(SNAPSHOT_TEAMS, DIV_ALL_AGE)}
          active="teams"
          onBlocked={() => {}}
          onToggleOverview={() => {}}
        />
      </div>
      <div className={shellStyles.workspaceSplit}>
        <DivisionRail
          scope="teams"
          snapshot={SNAPSHOT_TEAMS}
          currentDivisionId={DIV_ALL_AGE}
          collapsed={false}
          onToggleCollapse={() => {}}
        />
        <div className={styles.rightPlaceholder}>
          <div className={styles.rightHeader}>
            <h3>全齡組</h3>
            <span className={styles.rightHeaderCount}>28 隊</span>
          </div>
          <div className={styles.greyBox}>1024px 右側內容占位</div>
          <FlowActionBar
            status="已自動儲存"
            actions={<FlowNextLink href="#" label="U13" />}
          />
        </div>
      </div>
    </BoardFrame>
  );
}

function Case457() {
  return (
    <BoardFrame code="457" title="最後一組下一步：顯示未完成組別提示但仍可前進">
      <div className={shellStyles.chrome}>
        <SpecimenHeader />
        <FlowNavigation
          steps={buildOrganizerFlow(SNAPSHOT_TEAMS, DIV_U13)}
          active="teams"
          onBlocked={() => {}}
          onToggleOverview={() => {}}
        />
      </div>
      <div className={shellStyles.workspaceSplit}>
        <DivisionRail
          scope="teams"
          snapshot={SNAPSHOT_TEAMS}
          currentDivisionId={DIV_U13}
          collapsed={false}
          onToggleCollapse={() => {}}
        />
        <div className={styles.rightPlaceholder}>
          <div className={styles.rightHeader}>
            <h3>U13</h3>
            <span className={styles.rightHeaderCount}>0 隊</span>
          </div>
          <div className={styles.greyBox}>最後一組內容占位</div>
          <FlowActionBar
            status="已自動儲存"
            actions={
              <>
                <Link href="#" className={shellStyles.incompleteHint}>
                  <Icon name="triangle-alert" size={14} className={shellStyles.incompleteHintWarnIcon} />
                  U13尚無隊伍
                  <Icon name="chevron-right" size={14} />
                </Link>
                <FlowNextLink href="#" label="賽制" />
              </>
            }
          />
        </div>
      </div>
    </BoardFrame>
  );
}

function Case505() {
  return (
    <BoardFrame code="505" title="賽程：組別清單收合（最多 3 字）＋ Tooltip 顯示完整資訊">
      <div className={shellStyles.chrome}>
        <SpecimenHeader status="已產生賽程" />
        <FlowNavigation
          steps={buildOrganizerFlow(SNAPSHOT_SCHEDULE_ALL_DONE, null)}
          active="generate"
          onBlocked={() => {}}
          onToggleOverview={() => {}}
        />
      </div>
      <div className={shellStyles.workspaceSplit}>
        <DivisionRail
          scope="schedule"
          snapshot={SNAPSHOT_SCHEDULE_ALL_DONE}
          currentDivisionId={null}
          collapsed
          onToggleCollapse={() => {}}
        />
        <div className={styles.rightPlaceholder}>
          <div className={styles.rightHeader}>
            <h3>全部組別</h3>
            <span className={styles.rightHeaderCount}>129 場</span>
            <span style={{ marginLeft: 16 }}>
              <Tooltip
                open
                placement="right"
                content={
                  <>
                    <b>全齡組</b>
                    <span className={styles.tooltipNum}>55 場</span>
                    <span className={styles.tooltipNum}>12/12 08:00 – 12/13 16:20</span>
                    <span>排得進 · 已產生</span>
                  </>
                }
              >
                <Badge tone="neutral" variant="outline" size="sm">Tooltip 示意</Badge>
              </Tooltip>
            </span>
          </div>
          <div className={styles.greyBox}>右側賽程內容占位</div>
        </div>
      </div>
    </BoardFrame>
  );
}

function CaseZeroDivisions() {
  const [blockedMsg, setBlockedMsg] = useState('');
  const steps = buildOrganizerFlow(SNAPSHOT_EMPTY_DIVISIONS, null);

  return (
    <BoardFrame code="ZERO" title="零組別：組別下一步停用並提示先新增組別，步驟列隊伍／賽制／賽程點不進去">
      <div className={shellStyles.chrome}>
        <SpecimenHeader />
        <FlowNavigation
          steps={steps}
          active="divisions"
          onBlocked={setBlockedMsg}
          onToggleOverview={() => {}}
        />
      </div>
      <div className={styles.rightPlaceholder}>
        <div className={styles.greyBox}>
          {blockedMsg ? `點選鎖定步驟提示：${blockedMsg}` : '尚無組別內容占位（試著點擊上方「隊伍／賽制／賽程／發布」）'}
        </div>
        <FlowActionBar
          status="已自動儲存"
          actions={
            <>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>請先新增組別</span>
              <Button type="button" variant="primary" disabled iconRight="arrow-right">
                下一步：隊伍
              </Button>
            </>
          }
        />
      </div>
    </BoardFrame>
  );
}

const CASES: ReadonlyArray<{ key: string; label: string; render: () => ReactNode }> = [
  { key: '449', label: '449 步驟狀態', render: () => <Case449 /> },
  { key: '450', label: '450 展開清單', render: () => <Case450 /> },
  { key: '451', label: '451 0 隊組別', render: () => <Case451 /> },
  { key: '455', label: '455 總覽開啟', render: () => <Case455 /> },
  { key: '456', label: '456 1024 寬', render: () => <Case456 /> },
  { key: '457', label: '457 最後一組提示', render: () => <Case457 /> },
  { key: '505', label: '505 收合＋Tooltip', render: () => <Case505 /> },
  { key: 'empty', label: '零組別', render: () => <CaseZeroDivisions /> },
];

function ShellSpecimenInner() {
  const searchParams = useSearchParams();
  const activeCase = searchParams.get('case');
  const visible = activeCase ? CASES.filter((entry) => entry.key === activeCase) : CASES;

  return (
    <main className={styles.page}>
      <header className={styles.intro}>
        <Badge tone="accent" variant="soft" size="sm">ORGANIZER V2 · S02 SHELL</Badge>
        <h1>Organizer v2 外殼樣本頁（步驟列、組別清單、設定總覽）</h1>
        <p>以固定假資料展示 449、450、451、455、456、457、505 與零組別狀態。</p>
        <nav className={styles.navPills} aria-label="樣本狀態切換">
          <Link
            href="/style-check/organizer-v2/shell"
            className={`${styles.navPill}${!activeCase ? ` ${styles.navPillActive}` : ''}`}
          >
            全部狀態
          </Link>
          {CASES.map((entry) => (
            <Link
              key={entry.key}
              href={`/style-check/organizer-v2/shell?case=${entry.key}`}
              className={`${styles.navPill}${activeCase === entry.key ? ` ${styles.navPillActive}` : ''}`}
            >
              {entry.label}
            </Link>
          ))}
        </nav>
      </header>

      {(visible.length > 0 ? visible : CASES).map((entry) => (
        <div key={entry.key}>{entry.render()}</div>
      ))}
    </main>
  );
}

export default function OrganizerV2ShellStyleCheckPage() {
  return (
    <Suspense>
      <ShellSpecimenInner />
    </Suspense>
  );
}
