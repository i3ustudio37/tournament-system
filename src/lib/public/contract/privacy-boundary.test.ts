import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const CONTRACT_DIR = dirname(fileURLToPath(import.meta.url));
const FORBIDDEN_PRIVATE_KEYS = new Set([
  'owner_id',
  'ownerId',
  'operation_log',
  'operationLog',
  'team_withdrawals',
  'teamWithdrawals',
  'match_score_voids',
  'matchScoreVoids',
  'overrideReason',
  'createdBy',
]);

function collectContractProperties(filePath: string): {
  allProps: string[];
  byInterface: Map<string, string[]>;
} {
  const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const allProps: string[] = [];
  const byInterface = new Map<string, string[]>();

  function visitTypeMembers(members: ts.NodeArray<ts.TypeElement>, bucket?: string[]) {
    for (const member of members) {
      if (ts.isPropertySignature(member) && member.name) {
        const name = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) ? member.name.text : member.name.getText(source);
        allProps.push(name);
        if (bucket) bucket.push(name);
      }
      if (ts.isPropertySignature(member) && member.type) {
        visitTypeNode(member.type);
      }
    }
  }

  function visitTypeNode(node: ts.TypeNode) {
    if (ts.isTypeLiteralNode(node)) {
      visitTypeMembers(node.members);
    } else if (ts.isArrayTypeNode(node)) {
      visitTypeNode(node.elementType);
    } else if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
      for (const t of node.types) visitTypeNode(t);
    } else if (ts.isParenthesizedTypeNode(node)) {
      visitTypeNode(node.type);
    }
  }

  for (const stmt of source.statements) {
    if (ts.isInterfaceDeclaration(stmt)) {
      const bucket: string[] = [];
      byInterface.set(stmt.name.text, bucket);
      visitTypeMembers(stmt.members, bucket);
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      visitTypeNode(stmt.type);
    }
  }

  return { allProps, byInterface };
}

function collectJsonFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsonFiles(fullPath));
    } else if (entry.name.endsWith('.json')) {
      results.push(fullPath);
    }
  }
  return results;
}

function collectKeysFromJson(value: unknown, keys: Set<string>) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeysFromJson(item, keys);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      keys.add(key);
      collectKeysFromJson(nested, keys);
    }
  }
}

describe('public contract organizer-privacy boundary', () => {
  const { allProps, byInterface } = collectContractProperties(join(CONTRACT_DIR, 'v1.ts'));

  it('declares PublicTournamentV1 and PublicAdvancementAdjustmentV1 without organizer-only fields', () => {
    expect(allProps.length).toBeGreaterThan(20);
    const leaked = allProps.filter((prop) => FORBIDDEN_PRIVATE_KEYS.has(prop));
    expect(leaked).toEqual([]);

    const adjustmentProps = byInterface.get('PublicAdvancementAdjustmentV1');
    expect(adjustmentProps?.slice().sort()).toEqual(['kind', 'replacementTeamId', 'stageId', 'teamId']);
  });

  it('contains no organizer-only keys in contract JSON snapshots/fixtures', () => {
    const jsonFiles = collectJsonFiles(CONTRACT_DIR);
    expect(jsonFiles.length).toBeGreaterThan(0);

    for (const jsonFile of jsonFiles) {
      const parsed: unknown = JSON.parse(readFileSync(jsonFile, 'utf8'));
      const keys = new Set<string>();
      collectKeysFromJson(parsed, keys);
      const leaked = [...keys].filter((key) => FORBIDDEN_PRIVATE_KEYS.has(key));
      expect(leaked, `${jsonFile} leaked organizer-only keys`).toEqual([]);
    }
  });
});
