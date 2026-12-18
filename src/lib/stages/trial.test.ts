import { describe, expect, it } from 'vitest';

import { drawBracketOrder, drawGroups, type DrawSnapshot } from '@/lib/engine';

import { seededRng, trialSchedule } from './trial';
import { stageOf, threeDivisionEvent } from './trial-fixtures';

describe('seededRng', () => {
  it('is deterministic per seed and stays in [0, 1)', () => {
    const first = seededRng('stage-1');
    const second = seededRng('stage-1');
    const values = Array.from({ length: 50 }, () => first());
    expect(values).toEqual(Array.from({ length: 50 }, () => second()));
    expect(values.every((value) => value >= 0 && value < 1)).toBe(true);
    expect(values).not.toEqual(Array.from({ length: 50 }, ((rng) => () => rng())(seededRng('stage-2'))));
  });
});

describe('trialSchedule', () => {
  it('draws a new Swiss opening round provisionally and keeps the input empty', () => {
    const event = threeDivisionEvent();
    const [division] = event.divisions;
    const stage = stageOf('swiss', 1, 'Swiss', 'swiss', {
      pointsToWin: 13, roundCount: 3, advanceCount: null, time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    }, division.division.id);
    const input = { tournamentId: 't', resources: event.schedule,
      divisions: [{ ...division, stages: [stage], roster: division.roster.slice(0, 7) }], drawSnapshots: {} };
    const trial = trialSchedule(input);
    expect(trial).toEqual(trialSchedule(input));
    expect(trial.temporaryDraw).toBe(true);
    expect(trial.result).toMatchObject({ ok: true, stages: [{ drawSnapshot: { kind: 'swiss' } }] });
    expect(input.drawSnapshots).toEqual({});
  });
  it('draws stages that have no draw yet with a temporary draw, and says so', () => {
    const event = threeDivisionEvent();
    const trial = trialSchedule({ tournamentId: 't', resources: event.schedule, divisions: event.divisions });
    expect(trial.temporaryDraw).toBe(true);
    expect(trial.result.ok).toBe(true);
  });

  it('is repeatable: the same input trials to the same answer', () => {
    const event = threeDivisionEvent();
    const input = { tournamentId: 't', resources: event.schedule, divisions: event.divisions };
    const a = trialSchedule(input);
    const b = trialSchedule(input);
    expect(a.result.ok && b.result.ok && a.result.divisionSummaries).toEqual(
      b.result.ok ? b.result.divisionSummaries : null,
    );
  });

  it('writes nothing and keeps a real saved draw instead of redrawing it', () => {
    const event = threeDivisionEvent();
    const a1 = event.divisions[0];
    const real = drawGroups(a1.roster as never, { method: 'random', sameUnit: 'separate', groupCount: 3 }, () => 0.42);
    const input = {
      tournamentId: 't', resources: event.schedule, divisions: event.divisions,
      drawSnapshots: { A1: real } as Record<string, DrawSnapshot>,
    };
    const frozen = JSON.stringify(input.drawSnapshots);
    const trial = trialSchedule(input);
    // B1 and C1 still lacked a draw; A1 kept its own.
    expect(trial.temporaryDraw).toBe(true);
    expect(JSON.stringify(input.drawSnapshots)).toBe(frozen);
    expect(trial.result.ok && trial.result.stages.find((entry) => entry.stage.id === 'A1')?.drawSnapshot).toEqual(real);
  });

  it('is not temporary when every needed draw exists', () => {
    const event = threeDivisionEvent();
    const snapshots: Record<string, DrawSnapshot> = {
      A1: drawGroups(event.divisions[0].roster as never, { method: 'random', sameUnit: 'separate', groupCount: 3 }, () => 0.1),
      B1: drawGroups(event.divisions[1].roster as never, { method: 'random', sameUnit: 'separate', groupCount: 2 }, () => 0.1),
      C1: drawBracketOrder(event.divisions[2].roster as never, () => 0.1),
    };
    const trial = trialSchedule({
      tournamentId: 't', resources: event.schedule, divisions: event.divisions, drawSnapshots: snapshots,
    });
    expect(trial.temporaryDraw).toBe(false);
    expect(trial.result.ok).toBe(true);
  });

  it('ends at the same time as a real draw for the same team and group counts', () => {
    const event = threeDivisionEvent();
    const temporary = trialSchedule({ tournamentId: 't', resources: event.schedule, divisions: event.divisions });
    expect(temporary.result.ok).toBe(true);
    if (!temporary.result.ok) return;

    for (const seed of [0.05, 0.37, 0.61, 0.93]) {
      const rng = () => seed;
      const real: Record<string, DrawSnapshot> = {
        A1: drawGroups(event.divisions[0].roster as never, { method: 'random', sameUnit: 'separate', groupCount: 3 }, rng),
        B1: drawGroups(event.divisions[1].roster as never, { method: 'random', sameUnit: 'separate', groupCount: 2 }, rng),
        C1: drawBracketOrder(event.divisions[2].roster as never, rng),
      };
      const withReal = trialSchedule({
        tournamentId: 't', resources: event.schedule, divisions: event.divisions, drawSnapshots: real,
      });
      expect(withReal.temporaryDraw).toBe(false);
      expect(withReal.result.ok).toBe(true);
      if (!withReal.result.ok) continue;
      expect(withReal.result.divisionSummaries.map((entry) => [entry.divisionId, entry.matchCount, entry.end]))
        .toEqual(temporary.result.divisionSummaries.map((entry) => [entry.divisionId, entry.matchCount, entry.end]));
    }
  });
});
