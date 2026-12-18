'use client';

import { useState } from 'react';
import { Card } from '@/ds';
import { Section } from '@/components/layout';
import { TeamsView } from '@/app/(app)/t/[id]/teams/TeamsView';
import { TeamRoster } from '@/app/(app)/t/[id]/teams/TeamRoster';
import { ImportPanel } from '@/app/(app)/t/[id]/teams/ImportPanel';
import { AddTeamButton } from '@/app/(app)/t/[id]/teams/TeamTools';
import { TeamControls } from '@/app/(app)/t/[id]/teams/TeamControls';
import type { ImportPreviewState, TeamWriteState } from '@/app/(app)/t/[id]/teams/actions';
import type { ImportPreview } from '@/lib/teams/types';
import styles from '@/app/(app)/t/[id]/teams/teams.module.css';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const teams = [
  { id: 'synthetic-a', teamNo: 1, name: '台北磐石', org: '雲光市滾球運動協會', seed: 1,
    ...EMPTY_TEAM_STAFF, leader: '風虹君', coach: '海藍君', member1: '風松君', member2: '海葉君' },
  { id: 'synthetic-b', teamNo: 2, name: '臺中青山', org: null, seed: null, ...EMPTY_TEAM_STAFF },
];
const preview: ImportPreview = {
  rows: [{ rowNumber: 2, name: '合成預覽隊伍', org: '驗證用', seed: 1, divisionName: '公開組', ...EMPTY_TEAM_STAFF }],
  issues: [], importable: true, newDivisions: [],
};

// Presentation-only outcomes. The real server always reparses uploads;
// this isolated specimen does not access a database or modify a roster.
async function previewFixture(_: ImportPreviewState, data: FormData): Promise<ImportPreviewState> {
  const overwrite = data.get('mode') === 'overwrite';
  const newDivision = data.get('createMissingDivisions') === 'on';
  return { error: null, at: Date.now(), blocked: overwrite ? '公開組已建立賽制階段，無法覆蓋。' : null,
    preview: { ...preview, newDivisions: newDivision ? ['新增組'] : [],
      issues: newDivision ? [{ rowNumber: 3, column: '隊伍名稱', severity: 'error', message: '第 3 列隊名必填' }] : [],
      importable: !newDivision } };
}
async function writeFixture(): Promise<TeamWriteState> {
  return { error: null, savedAt: Date.now(), imported: 1 };
}

export default function TeamsSpecimen() {
  const [slowFailure, setSlowFailure] = useState(false);
  async function controlFixture(): Promise<TeamWriteState> {
    if (!slowFailure) return writeFixture();
    await new Promise((resolve) => setTimeout(resolve, 15000));
    return { error: '合成失敗：請稍後重試。', savedAt: null, imported: 0 };
  }
  return <TeamsView meta="公開組目前有 2 隊"
    divisionNavigation={<><a className={styles.divisionLink} href="#roster" aria-current="page">公開組</a><a className={styles.divisionLink} href="#import">練習組</a></>}>
    <div id="import"><ImportPanel tournamentId="synthetic" divisionId="synthetic" divisionsWithStages={['公開組']}
      previewActionFn={previewFixture} confirmActionFn={writeFixture} /></div>
    <Section title="手動新增至「公開組」"><Card padding="var(--space-6)">
      <AddTeamButton disabled={false} tournamentId="synthetic" divisionId="synthetic" divisionName="公開組"
        isPublished={false} actionFn={writeFixture} />
    </Card></Section>
    <Section id="roster" title="公開組 · 2"><Card padding="var(--space-2)">
      <label className={styles.neutralCheckbox}><input type="checkbox" checked={slowFailure}
        onChange={(event) => setSlowFailure(event.target.checked)} />延遲並顯示合成錯誤</label>
      <TeamRoster teams={teams} divisionName="公開組" renderControls={(team) => <TeamControls
        tournamentId="synthetic" divisionId="synthetic" team={team} hasStages
        editActionFn={controlFixture} removeActionFn={controlFixture} />} />
    </Card></Section>
  </TeamsView>;
}
