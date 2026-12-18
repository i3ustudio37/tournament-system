'use client';

/**
 * Organizer Setup v2 Confirmation Sheet Specimen Page (S03).
 * Route: /style-check/organizer-v2/confirm
 * Renders all 7 variants from board 494 (CfmSheet.dc.html).
 */

import { useState } from 'react';
import { Badge, Button } from '@/ds';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import styles from './confirm.module.css';

type SpecimenProps =
  | {
    level: 1 | 2 | 3;
    title: string;
    body?: string;
    impacts?: readonly string[];
    checkLabel?: string;
    confirmLabel: string;
    confirmIcon?: string;
    danger?: boolean;
  }
  | {
    level: 4;
    title: string;
    body?: string;
    expectedName: string;
    impacts?: readonly string[];
    confirmLabel: string;
    confirmIcon?: string;
    danger?: boolean;
  };

interface SpecimenSpec {
  id: string;
  caption: string;
  props: SpecimenProps;
}

const SPECIMENS: readonly SpecimenSpec[] = [
  {
    id: 'regen-all',
    caption: '1 · 全部重新產生（無已調整）',
    props: {
      level: 1,
      title: '全部重新產生',
      impacts: [
        '126 場會重新排',
        '3 場已鎖定，不動',
        '場次號會依新的時間重新編，已列印的賽程表要重印。',
      ],
      confirmLabel: '全部重新產生',
    },
  },
  {
    id: 'regen-division',
    caption: '2 · 重新產生單組＋勾選（CF2）',
    props: {
      level: 2,
      title: '重新產生公開組',
      impacts: [
        '47 場會重新排',
        '2 場已調整、沒鎖定，會被蓋掉',
        '8 場已鎖定，不動',
        '公開組的場次號會重新編，已列印的賽程表要重印。',
      ],
      checkLabel: '我了解 2 場已調整的會被蓋掉',
      confirmLabel: '重新產生',
    },
  },
  {
    id: 'division-days',
    caption: '3 · 修改組別比賽日・時段・場地',
    props: {
      level: 1,
      title: '修改全齡組的比賽日',
      impacts: [
        '55 場全齡組的賽程會清除',
        '修改後回「賽程」重新產生，或用「補進空檔」只排這一組。',
      ],
      confirmLabel: '清除並修改',
    },
  },
  {
    id: 'stage-structure',
    caption: '4 · 修改賽制・重新抽籤',
    props: {
      level: 2,
      title: '修改公開組階段 1 的賽制',
      impacts: [
        '8 組抽籤結果會清除',
        '55 場公開組的賽程會清除',
        '重新抽籤用同一個視窗，標題改成「重新抽籤公開組」。',
      ],
      checkLabel: '我了解會清除上述 55 場，修改後要到「產生賽程」重新產生',
      confirmLabel: '清除並修改',
    },
  },
  {
    id: 'delete-division',
    caption: '5 · 刪除組別',
    props: {
      level: 4,
      title: '刪除組別',
      body: '確定要刪除「U13」嗎？完整名稱必須逐字相同，包含前後空白。',
      expectedName: 'U13',
      impacts: [
        '12 隊隊伍會刪除',
        '1 個賽制階段會刪除',
        '19 場賽程會刪除',
        '無法復原',
      ],
      confirmLabel: '刪除組別',
      confirmIcon: 'trash-2',
      danger: true,
    },
  },
  {
    id: 'renumber',
    caption: '6 · 依時間重新編號（S12 接線）',
    props: {
      level: 1,
      title: '依時間重新編號',
      impacts: [
        '130 場照開打時間重新排場次號',
        '2 場號碼會改變',
        '已列印或傳出去的賽程表要重印。',
      ],
      confirmLabel: '重新編號',
    },
  },
  {
    id: 'copy-format',
    caption: '7 · 套用其他組別的賽制（S09 接線）',
    props: {
      level: 1,
      title: '把公開組的賽制套用到 U13',
      impacts: [
        '1 個 U13 現在的階段會被取代（單一循環）',
        '2 個套用後的階段：預賽分組循環 4 組 → 決賽 8 強',
        '分組數、晉級數會照 U13 的 12 隊重新算。',
      ],
      confirmLabel: '套用',
    },
  },
];

export default function OrganizerV2ConfirmStyleCheckPage() {
  const [modalId, setModalId] = useState<string | null>(null);
  const [log, setLog] = useState('尚未觸發操作');
  const activeModal = SPECIMENS.find((entry) => entry.id === modalId) ?? null;

  return (
    <main className={styles.page}>
      <header className={styles.intro}>
        <Badge tone="accent" variant="soft" size="sm">ORGANIZER V2 · S03 CONFIRM SHEET (494)</Badge>
        <h1>確認視窗樣本（494 七個變體）</h1>
        <p>對照 CfmSheet.dc.html（494），固定寬 440、頁首眉標、28px 關閉鈕、影響說明框（D75）、勾選（D38）、欄位標籤 700（D11）、輸入框 Input lg（D30）與 14／20 頁尾配 40 按鈕（D72）。</p>
        <div className={styles.statusLine}>操作紀錄：{log}</div>
      </header>

      <section className={styles.sheet} aria-label="494 確認視窗七個變體">
        {SPECIMENS.map((spec) => (
          <div key={spec.id} className={styles.cell}>
            <div className={styles.cellMeta}>
              <Badge tone="neutral" variant="outline" size="sm">{spec.caption}</Badge>
              <Button variant="ghost" size="sm" onClick={() => setModalId(spec.id)}>
                開啟實際彈窗
              </Button>
            </div>
            {spec.props.level === 4 ? (
              <ConfirmDialog
                {...spec.props}
                variant="sheet"
                inline
                open
                onConfirm={() => setLog(`已確認：${spec.props.title}`)}
                onClose={() => setLog(`已取消：${spec.props.title}`)}
              />
            ) : (
              <ConfirmDialog
                {...spec.props}
                variant="sheet"
                inline
                open
                onConfirm={() => setLog(`已確認：${spec.props.title}`)}
                onClose={() => setLog(`已取消：${spec.props.title}`)}
              />
            )}
          </div>
        ))}
      </section>

      {activeModal && (activeModal.props.level === 4 ? (
        <ConfirmDialog
          {...activeModal.props}
          variant="sheet"
          open
          onConfirm={() => {
            setLog(`彈窗已確認：${activeModal.props.title}`);
            setModalId(null);
          }}
          onClose={() => {
            setLog(`彈窗已取消：${activeModal.props.title}`);
            setModalId(null);
          }}
        />
      ) : (
        <ConfirmDialog
          {...activeModal.props}
          variant="sheet"
          open
          onConfirm={() => {
            setLog(`彈窗已確認：${activeModal.props.title}`);
            setModalId(null);
          }}
          onClose={() => {
            setLog(`彈窗已取消：${activeModal.props.title}`);
            setModalId(null);
          }}
        />
      ))}
    </main>
  );
}
