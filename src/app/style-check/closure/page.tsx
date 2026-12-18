import { Page, PageHeader, Section, Stack } from '@/components/layout';
import { StatTile } from '@/ds';
import { ResourceControls } from '@/app/(app)/t/[id]/ResourceControls';
import { DeleteTournamentControl } from '@/app/(app)/DeleteTournamentControl';
import { AdjustMatchControl } from '@/app/(app)/t/[id]/schedule/AdjustMatchControl';

/** UI-only synthetic fixture: inspect dialogs, never submit the live actions. */
export default function ClosureSpecimen() {
  return <Page>
    <PageHeader title="管理操作驗收" description="合成資料；僅檢查版面、開關對話框與鍵盤，不送出任何資料。" />
    <Stack gap={4} wrap>
      <StatTile className="neutral-stat" value={4} label="隊伍" icon="users" />
      <StatTile className="neutral-stat" value={2} label="賽制階段" icon="layers" />
    </Stack>
    <Section title="確認操作">
      <Stack gap={4}>
        <DeleteTournamentControl id="synthetic" name="合成賽事" />
        <AdjustMatchControl tournamentId="synthetic" matchId="synthetic" matchLabel="合成決賽"
          courts={[{ courtNo: 1, name: '中央球場' }]} courtNo={1} startTime="09:00" exactTime />
      </Stack>
    </Section>
    <Section title="比賽日、場地與組別">
      <ResourceControls tournamentId="synthetic" revision={0} nextDate="2026-09-23" hasDays
        courts={[{ id: 'synthetic-court', courtNo: 1, name: '中央球場' }]}
        days={[{ id: 'synthetic-day', date: '2026-09-22', dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] }]} />
    </Section>
  </Page>;
}
