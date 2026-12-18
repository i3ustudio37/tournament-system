import { publicDirectoryV1Response } from '@/lib/public/api-directory-v1';
import { readPublicDirectory } from '@/lib/public/directory-read';

/** #138：App 找賽事。只有 CDN 快取 5 秒（ADR 0015），不讀／寫 cookie。 */
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return publicDirectoryV1Response(new URL(request.url).searchParams, readPublicDirectory);
}
