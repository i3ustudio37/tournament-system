/**
 * GET /t/[id]/teams/export — download this tournament's roster as .xlsx.
 *
 * A Route Handler rather than a Server Action, because an action returns a
 * value to the page that called it and cannot hand the browser a file.
 *
 * Unlike `/api/teams/template`, which is a blank form and deliberately public,
 * this response *is* the tournament's data — so it calls `requireUser()` and
 * re-checks ownership before building anything. A request for somebody else's
 * roster is a 404, not a 403: distinguishing them would confirm the id exists.
 *
 * `?division=<id>` 只匯出那一個組別，不帶就是整場賽事。兩份檔案的欄位完全相同，差
 * 別只在組別欄裡出現幾種名字——所以兩份都能原封不動地上傳回來，而只匯出一組再覆蓋
 * 回去，也就只會動到那一組（見 `ImportMode`）。
 *
 * 認不出來的 `division` 是 404，和「不是你的賽事」同一個出口：一個存在但不屬於你
 * 的組別 id，和一個根本不存在的組別 id，回應必須長得一樣。
 */

import { notFound } from 'next/navigation';

import { requireUser } from '@/lib/supabase/auth';
import { buildTeamExport } from '@/lib/teams/export';
import { pickTeamStaff } from '@/lib/teams/staff';
import { getTournamentDetail, listDivisionTargets, listTeams } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

/** ExcelJS is a Node library; keep this handler off the edge runtime. */
export const runtime = 'nodejs';

/** Per-request data behind a session cookie. Never cacheable. */
export const dynamic = 'force-dynamic';

const ASCII_FILENAME = 'team-roster.xlsx';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await requireUser();
  const { id: rawId } = await params;
  const id = parseTournamentId(rawId);

  if (id === null) notFound();

  const tournament = await getTournamentDetail(id, user.id);

  if (tournament === null) notFound();

  // 「有沒有帶 division」和「帶的能不能用」是兩件事，而且要分開判斷：格式壞掉的
  // 參數如果和「沒帶」走同一條路，主辦方按下「匯出男子雙人」會安靜地拿到整場賽事
  // 的名單——一個交出比要求更多資料的失敗模式。
  const rawDivision = new URL(request.url).searchParams.get('division');
  // 同一個 uuid 格式檢查：組別 id 和賽事 id 都是 `gen_random_uuid()` 產的。
  const requestedDivision = parseTournamentId(rawDivision);

  if (rawDivision !== null && requestedDivision === null) notFound();

  const [teams, divisions] = await Promise.all([
    listTeams(tournament.id),
    listDivisionTargets(tournament.id),
  ]);

  const only = divisions.find((division) => division.id === requestedDivision) ?? null;

  // 對不上這場賽事的任何一個組別：404，和「不是你的賽事」同一個出口。落回整場賽事
  // 會把主辦方沒有要的資料交出去。
  if (requestedDivision !== null && only === null) notFound();

  const nameById = new Map(divisions.map((division) => [division.id, division.name]));
  const orderById = new Map(divisions.map((division) => [division.id, division.divisionOrder]));

  const file = await buildTeamExport(
    teams
      .filter((team) => only === null || team.divisionId === only.id)
      // 組別順序優先，組別內再依編號——`listTeams` 只依 `team_no` 排，而多組別之後
      // 那個順序會把三個組別的第 1 隊排在一起，匯出的檔案讀起來像洗過牌。
      .sort((a, b) => {
        const byDivision =
          (orderById.get(a.divisionId) ?? 0) - (orderById.get(b.divisionId) ?? 0);

        return byDivision !== 0 ? byDivision : a.teamNo - b.teamNo;
      })
      .map((team) => ({
        divisionName: nameById.get(team.divisionId) ?? '',
        name: team.name,
        org: team.org,
        seed: team.seed,
        ...pickTeamStaff(team),
      })),
  );

  return new Response(new Uint8Array(file), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      // Two filenames on purpose: the plain one for clients that cannot read
      // RFC 5987, and `filename*` so everything modern gets the Chinese name
      // instead of a mojibake download. The tournament name is stripped of the
      // characters a Content-Disposition cannot carry unescaped.
      'Content-Disposition':
        `attachment; filename="${ASCII_FILENAME}"; ` +
        `filename*=UTF-8''${encodeURIComponent(downloadName(tournament.name, only?.name ?? null))}`,
      'Content-Length': String(file.byteLength),
      // The roster is one operator's data behind a session cookie. `private`
      // alone would still let the browser reuse it after a sign-out.
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * `<賽事> <組別> 隊伍名單.xlsx`, with anything a filename cannot hold removed.
 *
 * 組別名稱走同一道清洗，而不是被當成「反正是我們自己給的」。它和賽事名稱一樣是主
 * 辦方打進資料庫的字，也一樣會原封不動地走進一個 header 值裡。
 */
function downloadName(name: string, divisionName: string | null): string {
  // Control characters and the punctuation Windows refuses in a filename. A
  // control character in a header value is also how a response gets split.
  const clean = (value: string) => value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();

  const parts = [name, divisionName ?? ''].map(clean).filter((part) => part.length > 0);

  return `${parts.map((part) => `${part} `).join('')}隊伍名單.xlsx`;
}
