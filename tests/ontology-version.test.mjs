import { test } from 'node:test';
import assert from 'node:assert';
import { parseVersion, compareVersions } from '../Packages/InfinitumKit/ontology.ts';

test('parseVersion parses semver and rejects junk', () => {
  assert.deepStrictEqual(parseVersion('1.2.3'), [1, 2, 3]);
  assert.strictEqual(parseVersion('nope'), null);
});

test('compareVersions orders by major, minor, patch', () => {
  assert.ok(compareVersions([1, 0, 0], [2, 0, 0]) < 0);
  assert.ok(compareVersions([1, 3, 0], [1, 2, 9]) > 0);
  assert.strictEqual(compareVersions([1, 2, 3], [1, 2, 3]), 0);
});
