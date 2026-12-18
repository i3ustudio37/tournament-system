'use client';

/**
 * Organizer Setup v2 Design System specimen page.
 * Route: /style-check/organizer-v2
 * Uses synthetic placeholder text only; explicitly labels undecided spec values.
 */

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Badge,
  Button,
  Callout,
  Card,
  ChoiceCard,
  CourtRow,
  CourtTile,
  DayOptionRow,
  Dialog,
  Drawer,
  ListItem,
  Menu,
  Popover,
  SegmentedControl,
  SortableChapterRow,
  Stepper,
  Switch,
  Tag,
  Toast,
  Tooltip,
} from '@/ds';

interface SectionBlockProps {
  code: string;
  title: string;
  undecidedNote?: string;
  children: ReactNode;
}

function SectionBlock({ code, title, undecidedNote, children }: SectionBlockProps) {
  return (
    <Card style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Badge tone="neutral" variant="outline" size="sm">{code}</Badge>
          <h2 style={{ margin: 0, font: 'var(--fw-semibold) var(--fs-md)/1.3 var(--font-sans)', color: 'var(--text)' }}>
            {title}
          </h2>
        </div>
        {undecidedNote && (
          <Badge tone="warning" variant="soft" size="sm">
            未決數值：{undecidedNote}
          </Badge>
        )}
      </div>
      {children}
    </Card>
  );
}

export default function OrganizerV2StyleCheckPage() {
  const [segmentValue, setSegmentValue] = useState('a');
  const [switchAccent, setSwitchAccent] = useState(true);
  const [switchInk, setSwitchInk] = useState(true);
  const [dialogDefaultOpen, setDialogDefaultOpen] = useState(false);
  const [dialogCompactOpen, setDialogCompactOpen] = useState(false);
  const [choiceTile, setChoiceTile] = useState('opt-a');
  const [choiceRow, setChoiceRow] = useState('row-a');
  const [toastOpen, setToastOpen] = useState(true);
  const [toastLog, setToastLog] = useState('尚未觸發動作');
  const [stepperVal, setStepperVal] = useState(4);
  const [selectedCourts, setSelectedCourts] = useState(['1', '2', '3', '4']);
  const [dayOneChecked, setDayOneChecked] = useState(true);
  const [dayTwoChecked, setDayTwoChecked] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(true);
  const [menuSelected, setMenuSelected] = useState('m1');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [courtNames, setCourtNames] = useState(['中央球場', '副場地 A', '']);
  const [selectedChapter, setSelectedChapter] = useState('c1');
  const [hiddenChapters, setHiddenChapters] = useState<string[]>(['c3']);

  const toggleCourt = (label: string) => {
    setSelectedCourts((prev) =>
      prev.includes(label) ? prev.filter((item) => item !== label) : [...prev, label]
    );
  };

  return (
    <main
      style={{
        minHeight: '100vh',
        background: 'var(--bg)',
        color: 'var(--text)',
        padding: 'var(--space-6)',
      }}
    >
      <div style={{ maxWidth: 1080, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
        <header style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Badge tone="accent" variant="soft" size="sm">ORGANIZER V2 · DS S01</Badge>
          <h1 style={{ margin: 0, font: 'var(--fw-bold) var(--fs-2xl)/1.2 var(--font-display)', color: 'var(--text)' }}>
            Organizer v2 設計系統元件樣本
          </h1>
          <p style={{ margin: 0, font: 'var(--fw-regular) var(--fs-sm)/1.5 var(--font-sans)', color: 'var(--text-muted)' }}>
            本頁僅使用示意文字展示 §5 全部項目狀態與未決數值標註。
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <Link href="/style-check/organizer-v2/shell" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S02 外殼</Link>
            <Link href="/style-check/organizer-v2/confirm" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S03 確認視窗</Link>
            <Link href="/style-check/organizer-v2/settings" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S04 賽事設定</Link>
            <Link href="/style-check/organizer-v2/quick-setup" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S05 快速建立</Link>
            <Link href="/style-check/organizer-v2/divisions" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S06 組別步驟</Link>
            <Link href="/style-check/organizer-v2/teams-step" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S07 隊伍步驟</Link>
            <Link href="/style-check/organizer-v2/stage-templates" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S08 賽制範本</Link>
            <Link href="/style-check/organizer-v2/stage-editor" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S09b 賽制編輯畫面</Link>
            <Link href="/style-check/organizer-v2/stage-draw" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S09c 抽籤區</Link>
            <Link href="/style-check/organizer-v2/stage-cross-apply" style={{ font: 'var(--fw-semibold) var(--fs-xs)/1.4 var(--font-sans)', color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>S09c 跨組套用</Link>
          </div>
        </header>

        <SectionBlock
          code="D02"
          title="語意輔助色 Token（secondary-strong / secondary-soft）"
          undecidedNote="D02 strong = slate-700 / soft = slate-100"
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
            <div style={{ padding: 14, borderRadius: 'var(--radius-md)', background: 'var(--secondary-strong)', color: 'var(--on-accent)' }}>
              <div style={{ font: 'var(--fw-bold) var(--fs-sm)/1.3 var(--font-mono)' }}>--secondary-strong</div>
              <div style={{ font: 'var(--fw-regular) var(--fs-xs)/1.4 var(--font-sans)' }}>高對比輔助色底（slate-700）</div>
            </div>
            <div
              style={{
                padding: 14,
                borderRadius: 'var(--radius-md)',
                background: 'var(--secondary-soft)',
                color: 'var(--text)',
                borderWidth: 1,
                borderStyle: 'solid',
                borderColor: 'var(--border)',
              }}
            >
              <div style={{ font: 'var(--fw-bold) var(--fs-sm)/1.3 var(--font-mono)' }}>--secondary-soft</div>
              <div style={{ font: 'var(--fw-regular) var(--fs-xs)/1.4 var(--font-sans)' }}>淺階輔助色底（slate-100）</div>
            </div>
          </div>
        </SectionBlock>

        <SectionBlock
          code="G10"
          title="淺色陰影 Token（shadow-light-sm / md / lg / xl）"
          undecidedNote="G10 shadow-light-* 不透明度 0.08 / 0.12 / 0.16 / 0.22"
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 14 }}>
            {['sm', 'md', 'lg', 'xl'].map((lvl) => (
              <div
                key={lvl}
                style={{
                  padding: 16,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-elevated)',
                  borderWidth: 1,
                  borderStyle: 'solid',
                  borderColor: 'var(--border)',
                  boxShadow: `var(--shadow-light-${lvl})`,
                  font: 'var(--fw-semibold) var(--fs-xs)/1.3 var(--font-mono)',
                }}
              >
                --shadow-light-{lvl}
              </div>
            ))}
          </div>
        </SectionBlock>

        <SectionBlock code="D17" title="Button（既有 variant 與新增 ink 變體）">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <Button variant="primary">Primary 預設</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Danger</Button>
            <Button variant="ink" size="sm" iconLeft="check">完成</Button>
            <Button variant="ink">Ink 變體</Button>
            <Button variant="ink" disabled>Ink 停用</Button>
          </div>
        </SectionBlock>

        <SectionBlock code="D66" title="ListItem（selected 態與 padding 變體）">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <ListItem title="預設項目" meta="示意副標" trailing={<Tag>標籤</Tag>} />
            <ListItem title="選中項目（selected + default）" meta="示意已選狀態" selected chevron />
            <ListItem title="緊湊項目（compact）" meta="示意緊湊列" padding="compact" />
            <ListItem title="寬鬆項目（spacious + selected）" meta="示意寬鬆列" padding="spacious" selected />
          </div>
        </SectionBlock>

        <SectionBlock code="D36" title="SegmentedControl（accent 預設 vs ink 變體）">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center' }}>
            <SegmentedControl
              tone="accent"
              value={segmentValue}
              onChange={setSegmentValue}
              options={[
                { value: 'a', label: '選項甲' },
                { value: 'b', label: '選項乙' },
              ]}
            />
            <SegmentedControl
              tone="ink"
              value={segmentValue}
              onChange={setSegmentValue}
              options={[
                { value: 'a', label: '墨黑甲' },
                { value: 'b', label: '墨黑乙' },
              ]}
            />
          </div>
        </SectionBlock>

        <SectionBlock code="D37" title="Switch（accent 預設紅底 / ink 變體 / 停用）">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Switch checked={switchAccent} onChange={setSwitchAccent} />
              <span>預設紅底</span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Switch tone="ink" checked={switchInk} onChange={setSwitchInk} />
              <span>Ink 變體</span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Switch checked={false} onChange={() => {}} />
              <span>關閉</span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Switch checked disabled onChange={() => {}} />
              <span>停用</span>
            </label>
          </div>
        </SectionBlock>

        <SectionBlock code="D72/D73/D74" title="Dialog（既有預設快照不變 vs eyebrow / compactClose / footerCompact）">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <Button variant="secondary" onClick={() => setDialogDefaultOpen(true)}>
              開啟預設 Dialog
            </Button>
            <Button variant="ink" onClick={() => setDialogCompactOpen(true)}>
              開啟精簡關閉 + Eyebrow Dialog
            </Button>
          </div>
          <Dialog
            open={dialogDefaultOpen}
            onClose={() => setDialogDefaultOpen(false)}
            title="預設 Dialog 示意"
            footer={
              <>
                <Button variant="secondary" onClick={() => setDialogDefaultOpen(false)}>取消</Button>
                <Button variant="primary" onClick={() => setDialogDefaultOpen(false)}>確定</Button>
              </>
            }
          >
            <div>未傳入任何新 prop 時維持原始 DOM 與樣式輸出。</div>
          </Dialog>
          <Dialog
            open={dialogCompactOpen}
            onClose={() => setDialogCompactOpen(false)}
            eyebrow="SCHEMA PREVIEW"
            title="精簡關閉與緊湊按鈕列"
            compactClose
            footerCompact
            closeLabel="關閉視窗"
            footer={
              <>
                <Button variant="secondary" onClick={() => setDialogCompactOpen(false)}>取消</Button>
                <Button variant="ink" onClick={() => setDialogCompactOpen(false)}>套用</Button>
              </>
            }
          >
            <div>展示 eyebrow、28×28 compactClose 與 14／20 頁尾配 40 按鈕（footerCompact）。</div>
          </Dialog>
        </SectionBlock>

        <SectionBlock
          code="D44"
          title="ChoiceCard（tile 方格與 row 選項列）"
          undecidedNote="D44 標題 14、說明 13（避免 15 off-scale）"
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
            <ChoiceCard
              variant="tile"
              selected={choiceTile === 'opt-a'}
              title="方格項目甲（已選）"
              description="示意說明文字第一行。"
              onClick={() => setChoiceTile('opt-a')}
            />
            <ChoiceCard
              variant="tile"
              selected={choiceTile === 'opt-b'}
              title="方格項目乙（未選）"
              description="點擊切換選取狀態。"
              onClick={() => setChoiceTile('opt-b')}
            />
            <ChoiceCard
              variant="tile"
              dashed
              title="虛線補充選項"
              description="示意 dashed 邊框變體。"
              onClick={() => setChoiceTile('opt-c')}
            />
            <ChoiceCard
              variant="tile"
              disabled
              title="停用選項"
              description="無法點擊狀態。"
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <ChoiceCard variant="row" selected={choiceRow === 'row-a'} title="列選項甲" onClick={() => setChoiceRow('row-a')} />
            <ChoiceCard variant="row" selected={choiceRow === 'row-b'} title="列選項乙" onClick={() => setChoiceRow('row-b')} />
            <ChoiceCard variant="row" disabled title="列選項停用" />
          </div>
        </SectionBlock>

        <SectionBlock
          code="D81"
          title="Toast（浮動回饋膠囊）"
          undecidedNote="D81「復原」膠囊按鈕採 accent-soft 底"
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
            <Toast
              open={toastOpen}
              message="已修改示意欄位內容"
              actionLabel="復原"
              onAction={() => setToastLog('已點擊復原按鈕')}
              onDismiss={() => setToastOpen(false)}
            />
            <Toast
              open
              shadow="light-md"
              message="純訊息膠囊（light-md 陰影）"
            />
            {!toastOpen && (
              <Button variant="secondary" size="sm" onClick={() => setToastOpen(true)}>
                重開 Toast
              </Button>
            )}
            <span style={{ font: 'var(--fw-medium) var(--fs-xs)/1.3 var(--font-mono)', color: 'var(--text-subtle)' }}>
              狀態：{toastLog}
            </span>
          </div>
        </SectionBlock>

        <SectionBlock
          code="D83"
          title="Callout（四種語意提示框）"
          undecidedNote="D83 color-mix 10% 底 / 45% 邊框"
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
            <Callout tone="info" title="資訊提示" body="一般引導與補充說明示意。" />
            <Callout tone="success" title="完成提示" body="操作已套用之成功回饋示意。" />
            <Callout
              tone="warning"
              title="警告提示"
              body="需要注意的限制條件示意。"
              action={<Button variant="secondary" size="sm">檢視細節</Button>}
            />
            <Callout tone="danger" title="異常警示" body="高風險或阻斷狀況示意（role=alert）。" />
          </div>
        </SectionBlock>

        <SectionBlock code="D79 / X5" title="Tooltip（單行與多行，平塗無陰影）">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 36, alignItems: 'center', paddingTop: 56, paddingBottom: 16 }}>
            <Tooltip content="單行提示說明" open placement="top">
              <Button variant="secondary" size="sm">單行展開預覽</Button>
            </Tooltip>
            <Tooltip
              open
              placement="top"
              content={(
                <>
                  <span>多行第一行</span>
                  <span>多行第二行說明</span>
                </>
              )}
            >
              <Button variant="secondary" size="sm">多行展開預覽</Button>
            </Tooltip>
            <Tooltip content="滑鼠移入或鍵盤聚焦顯示" placement="bottom">
              <Button variant="ink" size="sm">互動 Hover / Focus</Button>
            </Tooltip>
          </div>
        </SectionBlock>

        <SectionBlock
          code="D32"
          title="Stepper（control-lg 高度與數值顯示框）"
          undecidedNote="D32 數值框寬 160 待決定（照畫板現值）"
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'center' }}>
            <Stepper value={stepperVal} onChange={setStepperVal} min={0} max={12} unit="組" />
            <Stepper value={0} min={0} unit="組" />
            <Stepper value={6} disabled unit="組" />
          </div>
        </SectionBlock>

        <SectionBlock code="D34 / G09" title="CourtTile（48×48，純數字 1–8，mono 14）與 DayOptionRow">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {['1', '2', '3', '4', '5', '6', '7', '8'].map((label) => (
              <CourtTile
                key={label}
                label={label}
                selected={selectedCourts.includes(label)}
                onToggle={() => toggleCourt(label)}
              />
            ))}
          </div>
          <div
            data-theme="dark"
            style={{
              display: 'inline-flex',
              flexWrap: 'wrap',
              gap: 8,
              alignItems: 'center',
              padding: 'var(--space-3) var(--space-4)',
              borderRadius: 'var(--radius-md)',
              background: 'var(--surface)',
              border: 'var(--border-w) solid var(--border)',
              color: 'var(--text)',
            }}
          >
            <span style={{ font: 'var(--fw-medium) var(--fs-2xs)/1.4 var(--font-mono)', color: 'var(--text-subtle)', marginRight: 4 }}>
              DARK
            </span>
            {['1', '2', '3', '4', '5', '6'].map((label) => (
              <CourtTile
                key={`dark-${label}`}
                label={label}
                selected={selectedCourts.includes(label)}
                onToggle={() => toggleCourt(label)}
              />
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <DayOptionRow
              checked={dayOneChecked}
              onChange={setDayOneChecked}
              title="第一日（已選）"
              hint="示意時段 08:30 – 17:30"
              trailing={<Badge tone="neutral" variant="soft" size="sm">可用</Badge>}
            />
            <DayOptionRow
              checked={dayTwoChecked}
              onChange={setDayTwoChecked}
              title="第二日（未選）"
              hint="點擊核取方塊或列文字切換"
              trailing={<Tag icon="calendar">保留</Tag>}
            />
            <DayOptionRow
              checked={false}
              disabled
              title="第三日（停用）"
              hint="示意停用列"
            />
          </div>
        </SectionBlock>

        <SectionBlock code="D78 / G06" title="Popover（浮出面板與焦點回復）">
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
            <Button
              variant="secondary"
              onClick={() => setPopoverOpen((prev) => !prev)}
            >
              {popoverOpen ? '關閉 Popover' : '開啟 Popover'}
            </Button>
            <Popover
              open={popoverOpen}
              onClose={() => setPopoverOpen(false)}
              title="示意浮動面板"
            >
              <div style={{ font: 'var(--fw-regular) var(--fs-sm)/1.5 var(--font-sans)', color: 'var(--text-muted)' }}>
                按 Esc 或右上關閉鈕可關閉並將焦點回復至觸發按鈕。
              </div>
            </Popover>
          </div>
        </SectionBlock>

        <SectionBlock code="D80 / G06" title="Menu（動作與選項清單，支援方向鍵 / Home / End / Esc）">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
            <Menu
              aria-label="示意動作選單"
              items={[
                { id: 'm1', label: '選項甲（已選）', icon: 'check', selected: menuSelected === 'm1', meta: '預設' },
                { id: 'm2', label: '選項乙', icon: 'sliders-horizontal', description: '附帶次要說明文字', selected: menuSelected === 'm2' },
                { id: 'div1', divider: true },
                { id: 'm3', label: '停用項目', icon: 'lock', disabled: true },
              ]}
              onSelect={(item) => setMenuSelected(item.id)}
            />
            <span style={{ font: 'var(--fw-medium) var(--fs-xs)/1.4 var(--font-mono)', color: 'var(--text-subtle)' }}>
              目前選取：{menuSelected}
            </span>
          </div>
        </SectionBlock>

        <SectionBlock
          code="D82"
          title="Drawer（右側滑出抽屜）"
          undecidedNote="D82 寬 900"
        >
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <Button variant="ink" onClick={() => setDrawerOpen(true)}>
              開啟寬 900 Drawer
            </Button>
          </div>
          <Drawer
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            eyebrow="DRAWER SPECIMEN"
            title="右側抽屜示意面板"
            footer={
              <>
                <Button variant="secondary" onClick={() => setDrawerOpen(false)}>取消</Button>
                <Button variant="ink" onClick={() => setDrawerOpen(false)}>完成</Button>
              </>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <Callout tone="info" title="焦點鎖定與 Esc 關閉" body="Drawer 開啟時會鎖定 Tab 焦點於面板內，關閉後回復原觸發按鈕。" />
              <Button variant="secondary" size="sm">抽屜內部焦點測試鈕</Button>
            </div>
          </Drawer>
        </SectionBlock>

        <SectionBlock code="G02" title="SortableChapterRow（規程章節可排序清單列）">
          <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 2, maxWidth: 280 }}>
            {[
              { id: 'c1', title: '目的', note: '' },
              { id: 'c2', title: '主辦單位', note: '系統帶入' },
              { id: 'c3', title: '比賽規定', note: '不顯示' },
            ].map((item) => (
              <SortableChapterRow
                key={item.id}
                title={item.title}
                note={item.note}
                selected={selectedChapter === item.id}
                hidden={hiddenChapters.includes(item.id)}
                onSelect={() => setSelectedChapter(item.id)}
                onToggleHidden={() =>
                  setHiddenChapters((prev) =>
                    prev.includes(item.id) ? prev.filter((k) => k !== item.id) : [...prev, item.id],
                  )
                }
              />
            ))}
          </ol>
        </SectionBlock>

        <SectionBlock code="G11" title="CourtRow（單一場地列與透明輸入框）">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 'var(--space-6)', borderTop: 'var(--border-w) solid var(--surface-3)' }}>
            {courtNames.map((name, idx) => (
              <CourtRow
                key={idx}
                courtNo={idx + 1}
                value={name}
                placeholder="未命名"
                onChange={(e) => {
                  const next = e.target.value;
                  setCourtNames((prev) => prev.map((v, i) => (i === idx ? next : v)));
                }}
                onDelete={() => {}}
              />
            ))}
          </div>
        </SectionBlock>
      </div>
    </main>
  );
}
