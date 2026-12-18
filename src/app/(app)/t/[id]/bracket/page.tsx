import { redirect } from 'next/navigation';

import { resolveLegacyBracketTarget } from '../division-routing';

export default async function LegacyBracketPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  redirect(await resolveLegacyBracketTarget(params));
}
