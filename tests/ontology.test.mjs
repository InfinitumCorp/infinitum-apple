import { test } from 'node:test';
import assert from 'node:assert';
import { Registry } from '../Packages/InfinitumKit/ontology.ts';

test('Registry: register and get object type', () => {
  const registry = new Registry();
  const type = {
    id: 'user',
    name: 'User',
    schema: { name: 'string' },
    version: '1.0.0'
  };
  registry.registerObjectType(type);
  assert.strictEqual(registry.getObjectType('user'), type);
});
