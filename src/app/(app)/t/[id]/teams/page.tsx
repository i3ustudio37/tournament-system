import { redirect } from 'next/navigation';

import { resolveLegacyTeamsTarget } from '../division-routing';

/**
 * Compatibility entry point. This GET only resolves and redirects; it never
 * creates a default division or performs any other mutation.
 */
export default async function LegacyTeamsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  redirect(await resolveLegacyTeamsTarget(params));
}
