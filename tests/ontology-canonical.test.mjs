import { test } from 'node:test';
import assert from 'node:assert';
import { canonicalJSON } from '../Packages/InfinitumKit/ontology-actions.ts';

test('canonicalJSON is independent of key order', () => {
  assert.strictEqual(canonicalJSON({ a: 1, b: { c: 2, d: 3 } }), canonicalJSON({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notStrictEqual(canonicalJSON({ a: 1 }), canonicalJSON({ a: 2 }));
});
