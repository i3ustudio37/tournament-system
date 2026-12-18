/**
 * GET /api/teams/template — download the blank team-roster spreadsheet.
 *
 * Deliberately unauthenticated: the response is a blank form. It contains no
 * tournament data, no team names and no identifiers, so gating it would only
 * stop a director from fetching the file on the machine where Excel actually
 * lives. The *upload* endpoint, which writes, is where authorisation belongs.
 */

import { buildTeamTemplate } from '@/lib/teams/template';

/** ExcelJS is a Node library; keep this handler off the edge runtime. */
export const runtime = 'nodejs';

/** The template is identical for every request, but it is cheap and building it
 *  fresh avoids shipping a stale binary if the columns ever change. */
export const dynamic = 'force-dynamic';

const ASCII_FILENAME = 'team-roster-template.xlsx';
const DISPLAY_FILENAME = '隊伍名單範本.xlsx';

export async function GET(): Promise<Response> {
  const file = await buildTeamTemplate();

  return new Response(new Uint8Array(file), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      // Two filenames on purpose: the plain one for clients that cannot read
      // RFC 5987, and `filename*` so everything modern gets the Chinese name
      // instead of a mojibake download.
      'Content-Disposition':
        `attachment; filename="${ASCII_FILENAME}"; ` +
        `filename*=UTF-8''${encodeURIComponent(DISPLAY_FILENAME)}`,
      'Content-Length': String(file.byteLength),
      'Cache-Control': 'no-store',
    },
  });
}
