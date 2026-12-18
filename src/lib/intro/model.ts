import { SITE_ORIGIN } from '@/lib/public/site';
import { readTournamentUnits, type TournamentUnits } from '@/lib/tournaments/units';
import { registrationLocalMinute, type RegistrationContact } from '@/lib/rules/validate';

import { isIntroAssetId, readIntroContent, type IntroContent } from './content';

export const INTRO_PHASES = ['none', 'upcoming', 'open', 'closed'] as const;
export type IntroPhase = typeof INTRO_PHASES[number];

export interface IntroRegistration {
  opensAt: string | null;
  opensImmediately: boolean | null;
  closesAt: string | null;
  url: string | null;
  entryFee: string | null;
  contacts: RegistrationContact[];
  phase: IntroPhase;
  open: boolean;
}

export interface TournamentIntro {
  code: string;
  name: string;
  venue: string | null;
  dates: string[];
  divisionNames: string[];
  units: TournamentUnits;
  registration: IntroRegistration;
  rulesPublic: boolean;
  schedulePublished: boolean;
  hideAt: string | null;
  indexable: boolean;
  heroAssetId?: string | null;
  content?: IntroContent;
}

export type IntroRead = TournamentIntro | { redirect: true; code: string } | null;
export interface OwnerIntro {
  intro: TournamentIntro;
  enabled: boolean;
  public: boolean;
  revision: number;
  registrationHidden: boolean;
  listedInDirectory: boolean;
  assetCount?: number;
}

export function isIntroCode(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 6 && value.length <= 64 && !/[^a-z0-9-]/u.test(value);
}

export function introPath(code: string): string {
  return `/p/${code}/intro`;
}

export function introUrl(code: string): string {
  return `${SITE_ORIGIN}${introPath(code)}`;
}

export function introHeroMediaPath(intro: Pick<TournamentIntro, 'code' | 'heroAssetId'>, ownerId?: string): string | undefined {
  if (!intro.heroAssetId) return undefined;
  const base = ownerId ? `/t/${ownerId}/intro` : introPath(intro.code);
  return `${base}/media/${intro.heroAssetId}`;
}

function record(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  throw new Error('Invalid tournament intro response');
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function parseIntro(value: unknown): TournamentIntro {
  const intro = record(value);
  const registration = record(intro.registration);
  const { code, name, venue, dates, divisionNames, rulesPublic, schedulePublished, hideAt, indexable, heroAssetId } = intro;
  const { opensAt, opensImmediately, closesAt, url, entryFee, contacts, phase, open } = registration;
  if (!isIntroCode(code) || typeof name !== 'string' || !isNullableString(venue)
      || !isStrings(dates) || !isStrings(divisionNames) || typeof rulesPublic !== 'boolean'
      || typeof schedulePublished !== 'boolean' || !isNullableString(hideAt) || typeof indexable !== 'boolean'
      || !isNullableString(opensAt) || !isNullableString(closesAt) || !isNullableString(url) || !isNullableString(entryFee)
      || (opensImmediately !== null && typeof opensImmediately !== 'boolean') || !Array.isArray(contacts)
      || !INTRO_PHASES.includes(phase as IntroPhase) || typeof open !== 'boolean'
      || (heroAssetId !== undefined && heroAssetId !== null && !isIntroAssetId(heroAssetId))) {
    throw new Error('Invalid tournament intro response');
  }

  const contactList = contacts.map((item: unknown) => {
    const { name, phone, email } = record(item);
    if (typeof name !== 'string' || !isNullableString(phone) || !isNullableString(email)) {
      throw new Error('Invalid tournament intro contact');
    }
    return { name, phone, email };
  });

  return {
    code, name, venue, dates, divisionNames, rulesPublic, schedulePublished, hideAt, indexable,
    units: readTournamentUnits(intro.units),
    heroAssetId: heroAssetId ?? null,
    content: readIntroContent(intro.content),
    registration: { opensAt, opensImmediately, closesAt, url, entryFee, contacts: contactList, phase: phase as IntroPhase, open },
  };
}

export function parsePublicIntro(value: unknown): IntroRead {
  if (value === null) return null;
  const row = record(value);
  if (row.redirect === true && isIntroCode(row.code)) return { redirect: true, code: row.code };
  return parseIntro(row);
}

export function parseOwnerIntro(value: unknown): OwnerIntro | null {
  if (value === null) return null;
  const row = record(value);
  if (typeof row.enabled !== 'boolean' || typeof row.public !== 'boolean'
      || typeof row.registrationHidden !== 'boolean' || typeof row.listedInDirectory !== 'boolean'
      || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 0) {
    throw new Error('Invalid tournament intro preview response');
  }
  return { intro: parseIntro(row.intro), enabled: row.enabled, public: row.public, revision: row.revision,
    registrationHidden: row.registrationHidden, listedInDirectory: row.listedInDirectory };
}

export function formatIntroMinute(value: string | null): string | null {
  const local = registrationLocalMinute(value);
  return local === null ? null : `${Number(local.slice(5, 7))}/${Number(local.slice(8, 10))} ${local.slice(11)}`;
}

export function introPhaseLabel(registration: IntroRegistration): string | null {
  switch (registration.phase) {
    case 'open': return '報名中';
    case 'closed': return '報名已截止';
    case 'upcoming': {
      const start = formatIntroMinute(registration.opensAt);
      return start === null ? null : `${start} 開始報名`;
    }
    case 'none': return null;
  }
}
