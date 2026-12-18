import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import { parseStartBatchForms, startBatchForm, startForm } from './forms';
import { parseMatchStart } from './live-buffer';

const fixture = boardFixture(20);
function uuid(n: number) {
  return `a511c000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

// The separate process activates React's server export condition. The actual
// Next.js browser encoder feeds multipart bytes to its Node action decoder.
function roundTrip(args: [FormData] | [string, FormData[], undefined]) {
  const result = execFileSync(process.execPath, ['--conditions=react-server', '-e', `
    const { readFileSync } = require('node:fs');
    const { Readable } = require('node:stream');
    const { pipeline } = require('node:stream/promises');
    const { encodeReply } = require('next/dist/compiled/react-server-dom-turbopack/client.browser');
    const { decodeReplyFromBusboy } = require('next/dist/compiled/react-server-dom-turbopack/server.node');
    const createBusboy = require('next/dist/compiled/busboy');

    const toForm = (entries) => {
      const form = new FormData();
      for (const [key, value] of entries) form.append(key, value);
      return form;
    };
    async function main() {
      const args = JSON.parse(readFileSync(0, 'utf8'));
      const body = await encodeReply(args.length === 1
        ? [toForm(args[0])]
        : [args[0], args[1].map(toForm), undefined]);
      const response = new Response(body);
      const busboy = createBusboy({ defParamCharset: 'utf8', headers: Object.fromEntries(response.headers) });
      const [decoded] = await Promise.all([
        decodeReplyFromBusboy(busboy, {}),
        pipeline(Readable.fromWeb(response.body), busboy),
      ]);
      const forms = decoded.length === 1 ? decoded : decoded[1];
      process.stdout.write(JSON.stringify(forms.map((form) => [...form])));
    }
    main().catch((error) => { console.error(error); process.exitCode = 1; });
  `], {
    input: JSON.stringify(args.length === 1 ? [[...args[0]]] : [args[0], args[1].map((form) => [...form])]),
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production' },
  });
  return JSON.parse(result) as [string, string][][];
}

it('loses the tenth form with the legacy FormData array over the same transport', () => {
  const forms = fixture.matches.slice(0, 10).map((match) => startForm(fixture.tournamentId, fixture.revision, match));
  const decoded = roundTrip([fixture.tournamentId, forms, undefined]);
  expect(decoded).toHaveLength(10);
  expect(decoded.slice(0, 9)).toEqual(forms.slice(0, 9).map((form) => [...form]));
  expect([...forms[9]]).not.toHaveLength(0);
  expect(decoded[9]).toEqual([]);
});

it.each([1, 3, 9, 10, 11, 16, 20, 64])('round-trips and parses all fields for %i selected matches', (count) => {
  const tournamentId = uuid(1);
  const { revision } = fixture;
  const matches = Array.from({ length: count }, (_, index) => {
    const match = fixture.matches[index % fixture.matches.length];
    return {
      ...match,
      id: uuid(100 + index),
      stageId: uuid(2),
      teamAId: match.teamAId === null ? null : uuid(1000 + 2 * index),
      teamBId: match.teamBId === null ? null : uuid(1001 + 2 * index),
      matchKey: `比賽-${index + 1}`,
      endScores: match.status === 'done' ? [{ a: 6, b: 0 }] : match.endScores,
      actualStartedAt: match.status === 'done' ? '2026-12-06T15:05:00.000Z' : match.actualStartedAt,
    };
  });
  const warningKey = 'confirmed-start-warning';
  const [entries] = roundTrip([startBatchForm(tournamentId, revision, matches, warningKey)]);
  const form = new FormData();
  for (const [key, value] of entries) form.append(key, value);

  expect(form.get('tournamentId')).toBe(tournamentId);
  expect(form.get('warningKey')).toBe(warningKey);
  const decoded = parseStartBatchForms(form);
  expect(Array.isArray(decoded)).toBe(true);
  if (!Array.isArray(decoded)) throw new Error('Expected parsed start forms');
  expect(decoded.map(parseMatchStart)).toEqual(matches.map((match) => ({
    action: 'start', matchId: match.id, expectedRevision: revision,
    expectedStageId: match.stageId, expectedMatchKey: match.matchKey,
    expectedTeamAId: match.teamAId, expectedTeamBId: match.teamBId,
    expectedScoreA: match.scoreA, expectedScoreB: match.scoreB, expectedEndScores: match.endScores,
    expectedStatus: match.status, expectedStartedAt: match.actualStartedAt,
  })));
});
