/** Synthetic probe for the same poller, never reads or writes a tournament. */
export function GET() { return Response.json({ revision: 1 }, { headers: { 'Cache-Control': 'no-store' } }); }
