import { describe, expect, it } from 'vitest';

import {
  divisionBracketPath,
  divisionSectionPath,
  divisionStagesPath,
  divisionStandingsPath,
  divisionTeamsPath,
  legacyBracketTarget,
  legacyDivisionSectionTarget,
  legacyStagesTarget,
  legacyStandingsTarget,
  legacyTeamsTarget,
  parseDivisionId,
} from './routing';

const TOURNAMENT_ID = '11111111-2222-3333-4444-555555555555';
const FIRST_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const SECOND_ID = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';

describe('parseDivisionId', () => {
  it('reuses tournament UUID semantics, including uppercase input', () => {
    expect(parseDivisionId(FIRST_ID)).toBe(FIRST_ID);
    expect(parseDivisionId(FIRST_ID.toUpperCase())).toBe(FIRST_ID.toUpperCase());
  });

  it.each(['', '   ', 'not-a-uuid', 'aaaaaaaa-bbbb-cccc-dddd', null, 7, { id: FIRST_ID }])(
    'rejects malformed or non-text input: %s',
    (raw) => {
      expect(parseDivisionId(raw)).toBeNull();
    },
  );
});

describe('divisionTeamsPath', () => {
  it('builds the canonical nested roster path', () => {
    expect(divisionTeamsPath(TOURNAMENT_ID, FIRST_ID)).toBe(
      `/t/${TOURNAMENT_ID}/d/${FIRST_ID}/teams`,
    );
  });
});

describe('division stage paths', () => {
  it('builds the typed section path and the canonical stage wrapper', () => {
    const expected = `/t/${TOURNAMENT_ID}/d/${FIRST_ID}/stages`;

    expect(divisionSectionPath(TOURNAMENT_ID, FIRST_ID, 'stages')).toBe(expected);
    expect(divisionStagesPath(TOURNAMENT_ID, FIRST_ID)).toBe(expected);
  });
});

describe('division result paths', () => {
  it('builds canonical bracket and standings paths', () => {
    expect(divisionBracketPath(TOURNAMENT_ID, FIRST_ID)).toBe(
      `/t/${TOURNAMENT_ID}/d/${FIRST_ID}/bracket`,
    );
    expect(divisionStandingsPath(TOURNAMENT_ID, FIRST_ID)).toBe(
      `/t/${TOURNAMENT_ID}/d/${FIRST_ID}/standings`,
    );
  });
});

describe('legacyTeamsTarget', () => {
  it('selects the lowest division_order even when the input is unsorted', () => {
    expect(
      legacyTeamsTarget(TOURNAMENT_ID, [
        { id: SECOND_ID, divisionOrder: 8 },
        { id: FIRST_ID, divisionOrder: 2 },
      ]),
    ).toBe(`/t/${TOURNAMENT_ID}/d/${FIRST_ID}/teams`);
  });

  it('uses the id as a deterministic tie-break without mutating the input', () => {
    const divisions = [
      { id: SECOND_ID, divisionOrder: 1 },
      { id: FIRST_ID, divisionOrder: 1 },
    ] as const;

    expect(legacyTeamsTarget(TOURNAMENT_ID, divisions)).toBe(
      `/t/${TOURNAMENT_ID}/d/${FIRST_ID}/teams`,
    );
    expect(divisions.map((division) => division.id)).toEqual([SECOND_ID, FIRST_ID]);
  });

  it('returns the tournament overview when no division exists', () => {
    expect(legacyTeamsTarget(TOURNAMENT_ID, [])).toBe(`/t/${TOURNAMENT_ID}`);
  });
});

describe('legacyStagesTarget', () => {
  it('selects the lowest division_order even when the input is unsorted', () => {
    expect(
      legacyStagesTarget(TOURNAMENT_ID, [
        { id: SECOND_ID, divisionOrder: 8 },
        { id: FIRST_ID, divisionOrder: 2 },
      ]),
    ).toBe(`/t/${TOURNAMENT_ID}/d/${FIRST_ID}/stages`);
  });

  it('uses the id as a deterministic tie-break without mutating the input', () => {
    const divisions = [
      { id: SECOND_ID, divisionOrder: 1 },
      { id: FIRST_ID, divisionOrder: 1 },
    ] as const;

    expect(legacyDivisionSectionTarget(TOURNAMENT_ID, divisions, 'stages')).toBe(
      `/t/${TOURNAMENT_ID}/d/${FIRST_ID}/stages`,
    );
    expect(divisions.map((division) => division.id)).toEqual([SECOND_ID, FIRST_ID]);
  });

  it('returns the tournament overview when no division exists', () => {
    expect(legacyStagesTarget(TOURNAMENT_ID, [])).toBe(`/t/${TOURNAMENT_ID}`);
  });
});

describe('legacy result targets', () => {
  it('selects the deterministic first division for bracket and standings', () => {
    const divisions = [
      { id: SECOND_ID, divisionOrder: 8 },
      { id: FIRST_ID, divisionOrder: 2 },
    ] as const;

    expect(legacyBracketTarget(TOURNAMENT_ID, divisions)).toBe(
      `/t/${TOURNAMENT_ID}?step=generate&d=2&view=bracket`,
    );
    expect(legacyStandingsTarget(TOURNAMENT_ID, divisions)).toBe(
      `/t/${TOURNAMENT_ID}/d/${FIRST_ID}/standings`,
    );
  });

  it('uses the all-division schedule table when no bracket division exists', () => {
    expect(legacyBracketTarget(TOURNAMENT_ID, [])).toBe(`/t/${TOURNAMENT_ID}?step=generate&view=table`);
    expect(legacyStandingsTarget(TOURNAMENT_ID, [])).toBe(`/t/${TOURNAMENT_ID}`);
  });
});
