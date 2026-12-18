'use client';

/**
 * 賽事單位（#13）的五個清單，放在「基本資料」表單裡，與名稱、地點一起按
 * 「儲存變更」送出。
 *
 * 每類一個清單、一列一個單位，「新增單位」加一列、每列可移除，與場地清單
 * （PR #30）同樣是平的列。每列送出一個 `units.<類別>` 欄位；空白列與同類重
 * 複由伺服器略過（`validateTournamentUnitsForm`），這裡不擋，打錯的列刪掉或
 * 留空都可以。
 *
 * 輸入框是受控的：React 在表單動作完成後會重設非受控欄位，存檔失敗時使用者
 * 剛打的單位會被清掉。儲存成功時外層表單以 `key` 重新掛載，清單改從伺服器
 * 回傳的資料重建。
 */

import { flushSync } from 'react-dom';
import { unitFocusTarget } from '@/lib/tournaments/unit-focus';
import feedback from '../../feedback.module.css';
import { useRef, useState } from 'react';

import { Button, IconButton, Input } from '@/ds';
import { MAX_UNIT_NAME_LENGTH } from '@/lib/text/public-text';
import {
  MAX_UNITS_PER_CATEGORY,
  UNIT_CATEGORIES,
  UNIT_CATEGORY_LABELS,
  type TournamentUnits,
  type UnitCategory,
} from '@/lib/tournaments/units';
import { unitFieldName } from '@/lib/tournaments/validate';

import styles from './ResourceLayout.module.css';

interface UnitDraft {
  key: number;
  value: string;
  /** 由「新增單位」加出來的列，掛載時取得焦點；從伺服器讀回的列不搶焦點。 */
  added: boolean;
}

function UnitCategoryList({ category, names }: { category: UnitCategory; names: readonly string[] }) {
  const label = UNIT_CATEGORY_LABELS[category];
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const nextKey = useRef(names.length);
  const [rows, setRows] = useState<UnitDraft[]>(() =>
    names.map((value, key) => ({ key, value, added: false })),
  );
  const full = rows.length >= MAX_UNITS_PER_CATEGORY;

  const addRow = () => {
    setRows((current) => {
      if (current.length >= MAX_UNITS_PER_CATEGORY) return current;
      const key = nextKey.current;
      nextKey.current += 1;
      return [...current, { key, value: '', added: true }];
    });
  };

  const updateRow = (key: number, value: string) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, value } : row)));
  };

  const removeRow = (key: number) => {
    const target = unitFocusTarget(rows.map((row) => row.key), key);
    flushSync(() => setRows((current) => current.filter((row) => row.key !== key)));
    const next = target === null ? fieldset.current?.querySelector<HTMLButtonElement>('[data-unit-add] button') : fieldset.current?.querySelector<HTMLInputElement>(`[data-unit-key="${target}"] input`);
    next?.focus();
  };

  return (
    <fieldset ref={fieldset} className={styles.unitGroup} data-unit-category={category}>
      <legend>{label}</legend>
      {rows.length > 0 && (
        <ol className={styles.unitList}>
          {rows.map((row, index) => (
            <li key={row.key} data-unit-key={row.key} className={`${styles.unitRow} ${row.added ? feedback.unitIn : ''}`}>
              <Input
                name={unitFieldName(category)}
                value={row.value}
                onChange={(event) => updateRow(row.key, event.target.value)}
                aria-label={`${label}第 ${index + 1} 個`}
                autoFocus={row.added}
              />
              <IconButton
                icon="x"
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => removeRow(row.key)}
                aria-label={`移除${label}第 ${index + 1} 個`}
              />
            </li>
          ))}
        </ol>
      )}
      <div className={styles.unitAdd} data-unit-add>
        <Button type="button" variant="ghost" size="sm" iconLeft="plus" onClick={addRow} disabled={full}>
          新增單位
        </Button>
        {full && <span className={styles.meta}>已達 {MAX_UNITS_PER_CATEGORY} 個上限</span>}
      </div>
    </fieldset>
  );
}

export function TournamentUnitsFields({ units, compact = false }: { units: TournamentUnits; compact?: boolean }) {
  return (
    <section
      className={styles.unitSection}
      aria-labelledby={compact ? undefined : 'tournament-units-heading'}
      aria-label={compact ? '賽事單位' : undefined}
    >
      {!compact && (
        <div className={styles.unitHeading}>
          <h3 id="tournament-units-heading">賽事單位</h3>
          <p className={styles.meta}>
            選填 · 每類最多 {MAX_UNITS_PER_CATEGORY} 個、每個最多 {MAX_UNIT_NAME_LENGTH} 字 ·
            空白列與同一類重複的單位存檔時會略過 · 會顯示在 QR 海報與公開頁
          </p>
        </div>
      )}
      <div className={styles.unitGroups}>
        {UNIT_CATEGORIES.map((category) => (
          <UnitCategoryList key={category} category={category} names={units[category] ?? []} />
        ))}
      </div>
    </section>
  );
}
