import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: () => { throw new Error('No database access in generator tests'); } }));
import { buildAtomicSchedulePayload, buildStagePlanWritePayload, buildSwissRoundPayload } from '@/lib/stages/repository';
import { buildStageStandings } from '@/lib/stages/results';
import { showsTiePlayoffNotice } from '@/lib/stages/tie-prompt';
import type { MatchRecord } from '@/lib/stages/types';

let generate: (today: string, email?: string) => string;
let sql: string;
let inspect: typeof import('./seed-test-all').inspectTestAllFixture;
beforeAll(async () => {
  process.env.SEED_TEST_ALL_NO_AUTORUN = '1';
  const generator = await import('./seed-test-all');
  generator.injectRepository({ buildAtomicSchedulePayload, buildStagePlanWritePayload, buildSwissRoundPayload });
  generate = generator.generateTestAllSql;
  inspect = generator.inspectTestAllFixture;
  sql = generate('2026-11-15');
});

describe('test-all replayable SQL safety contract', () => {
  it('uses exactly one transaction and stops on errors', () => {
    expect(sql.trim()).toMatch(/^begin;/);
    expect(sql.trim()).toMatch(/commit;$/);
    expect(sql.match(/^begin;/gm)).toHaveLength(1);
    expect(sql.match(/^commit;/gm)).toHaveLength(1);
    expect(sql).toContain('\\set ON_ERROR_STOP on');
  });
  it('has only temporary DDL, no auth writes, and no announcement RPC', () => {
    expect(sql).not.toMatch(/\btruncate\b/i);
    for (const ddl of sql.matchAll(/\b(create|alter|drop)\s+([^;]+)/gi)) {
      expect(ddl[1].toLowerCase()).toBe('create');
      expect(ddl[2]).toMatch(/^(?:temporary table|function) pg_temp\./);
    }
    expect(sql).not.toMatch(/(?:insert into|update|delete from)\s+auth\./i);
    expect(sql).toMatch(/set local role postgres;\s*insert into public.tournaments/);
    expect(sql).not.toContain('post_announcement_v1');
  });
  it('scopes every update and delete to the owner or resolved tournament id', () => {
    const writes = [...sql.matchAll(/\b(?:delete from|update)\s+[^;]+;/gi)].map(m => m[0]);
    expect(writes.length).toBeGreaterThan(2);
    for (const write of writes) {
      expect(write).toMatch(/public_slug = 'test-all'/);
      if (write.includes('public.tournaments set') || write.startsWith('delete from public.tournaments')) {
        expect(write).toContain("owner_id = current_setting('request.jwt.claim.sub')::uuid");
      }
    }
    for (const slug of sql.matchAll(/(?:public_slug|slug)\s*=\s*'([^']+)'/g)) expect(slug[1]).toBe('test-all');
  });
  it('checks owner existence, owner collision, retired slug, and push queue', () => {
    for (const message of ['owner email not found', 'test-all owner mismatch', 'test-all retired slug', 'test-all push queue is not empty']) expect(sql).toContain(`raise exception '${message}'`);
    const cleanup = sql.lastIndexOf('delete from public.push_outbox');
    expect(cleanup).toBeGreaterThan(sql.lastIndexOf('insert into public.announcements'));
    expect(sql.indexOf('test-all push queue is not empty')).toBeGreaterThan(cleanup);
  });
  it('publishes after all settings RPCs and before all scoring and Swiss writes', () => {
    const publish = sql.indexOf('public.publish_tournament(');
    expect(publish).toBeGreaterThan(0);
    for (const name of ['replace_division_resources', 'replace_division_stage_plan_v1', 'persist_tournament_schedule']) expect(sql.lastIndexOf(`public.${name}(`)).toBeLessThan(publish);
    for (const name of ['correct_match_score_v1', 'persist_swiss_round_v1', 'apply_advancement_v1']) expect(sql.indexOf(`public.${name}(`)).toBeGreaterThan(publish);
    expect(sql).toMatch(/insert into public.tournaments \([^)]*listed_in_directory\)\s*values \([^;]*'test-all', false\);/);
  });
  it('publishes rules through the owner RPC after inserting content and asserts before commit', () => {
    const insert = sql.indexOf('insert into public.tournament_rules');
    const rulesPublic = sql.indexOf('public.set_rules_public_v1(');
    expect(rulesPublic).toBeGreaterThan(insert);
    expect(rulesPublic).toBeLessThan(sql.indexOf('public.publish_tournament('));
    expect(sql).toContain('and published_at is not null');
    expect(sql.indexOf("raise exception 'test-all rules are not public'")).toBeGreaterThan(sql.lastIndexOf('public.call_matches_v1('));
    expect(sql.indexOf("raise exception 'test-all rules are not public'")).toBeLessThan(sql.indexOf('commit;'));
  });
  it('separates division names, team prefixes, and stage names', () => {
    const fixture = inspect('2026-11-15');
    expect(fixture.divisions.map(d => d.spec.name)).toEqual(['分組循環','分組雙敗','瑞士制','單組循環','兩階段循環','大組循環','單敗淘汰']);
    expect(fixture.divisions.map(d => d.stages.map(s => s.name))).toEqual([
      ['預賽','決賽與名次賽'], ['預賽','決賽'], ['積分賽'], ['循環賽'],
      ['第一階段','第二階段'], ['循環賽'], ['淘汰賽'],
    ]);
    fixture.divisions.forEach((division, index) => {
      const prefix = ['循','雙','瑞','單','階','大','淘'][index];
      expect(division.teams[0].name).toBe(`${prefix}虛構超級長隊名專供版面顯示測試之隊伍`);
      expect(division.teams[1].name).toBe(`${prefix} Test 混合隊`);
      expect(division.teams[2].name).toBe(`${prefix}・青禾03隊`);
      expect(division.teams.every(team => team.name.startsWith(prefix))).toBe(true);
    });
  });
  it('is byte deterministic; changing today changes only ISO dates', () => {
    expect(generate('2026-11-15')).toBe(sql);
    const other = generate('2027-01-03');
    expect(other).not.toBe(sql);
    const withoutDates = (value: string) => value.replace(/\d{4}-\d{2}-\d{2}/g, '<DATE>');
    expect(withoutDates(other)).toBe(withoutDates(sql));
    for (const date of ['2026-11-14', '2026-11-15', '2026-11-16']) expect(sql).toContain(date);
  });
  it('uses the engine to build all required groups, rounds, byes and today slots', () => {
    const fixture = inspect('2026-11-15');
    expect(fixture.divisions.map(d => d.teams.length)).toEqual([32,16,24,6,12,24,8]);
    expect(fixture.resources.courts).toHaveLength(12);
    expect(fixture.generated).toHaveLength(10);
    const todaySlots = new Set(fixture.generated.flatMap(g => g.rows.map(r => r.scheduled_at).filter(t => t?.startsWith('2026-11-15'))));
    expect(todaySlots.size).toBeGreaterThanOrEqual(20);
    expect(fixture.scorePlans.get('3:1')?.size).toBe(36);
    const swiss = fixture.generated.find(g => g.stage.format === 'swiss')!;
    expect(swiss.rows.filter(r => r.round_no >= 4)).toHaveLength(24);
    expect(swiss.rows.filter(r => r.round_no >= 4).every(r => !r.team_a_id && !r.team_b_id)).toBe(true);
    expect(fixture.scorePlans.get('7:1')?.size).toBe(8);
    expect(sql.match(/roster.team_no, '虛構林雲朵', '虛構陳星河', '虛構黃小石'/g)).toHaveLength(7);
    expect(sql).toContain('public.forfeit_match_v1(');
    expect(sql).toContain('public.override_advancement_v1(');
    expect(sql).toContain('public.call_matches_v1(');
  });
  it('shows a tie prompt within a 12-team F group using supported tie clusters', () => {
    const fixture = inspect('2026-11-15');
    const division = fixture.divisions[5]!;
    const generated = fixture.generated.find(g => g.stage.divisionId === division.id)!;
    const plan = fixture.scorePlans.get('6:1')!;
    const matches: MatchRecord[] = generated.rows.map((row, index) => {
      const score = plan.get(row.match_key)!;
      return {
        id: `f-${index}`, stageId: generated.stage.id, matchKey: row.match_key,
        roundNo: row.round_no, groupNo: row.group_no ?? null,
        teamAId: row.team_a_id ?? null, teamBId: row.team_b_id ?? null,
        scoreA: score.scoreA, scoreB: score.scoreB, status: score.status,
        matchNo: row.match_no ?? null, courtNo: row.court_no ?? null,
        scheduledAt: row.scheduled_at ?? null, exactTime: row.exact_time ?? false,
        conditional: row.conditional ?? false,
      };
    });
    const built = buildStageStandings({ manualRankings: [],
      stage: generated.stage, teams: division.teams, matches,
      entries: generated.entryRows.map(row => ({ teamId: row.team_id, groupNo: row.group_no ?? null })),
    });
    expect(built.tables.map(table => table.standings.length)).toEqual([12, 12]);
    expect(built.tables.map(table => showsTiePlayoffNotice(table, true))).toEqual([true, false]);
  });
  it('keeps expected divisions and all safety checks with a custom owner', () => {
    expect(generate('2026-11-15', 'fixture@example.invalid')).toContain("email = 'fixture@example.invalid'");
    for (const division of ['分組循環','分組雙敗','瑞士制','單組循環','兩階段循環','大組循環','單敗淘汰']) expect(sql).toContain(`('${division}',`);
    expect(() => generate('2026-02-30')).toThrow('Invalid --today');
  });
});
