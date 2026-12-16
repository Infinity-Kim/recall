'use strict';
// Бюджет обхода simulate: полносвязные app-слои не вешают сервер.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { simulate, validate } = require('../lib/schema-validate.js');
const { catalog, allFixtures } = require('./trainers-helpers.js');

const LAYERS = ['service', 'worker', 'agent', 'tool_server'];

/** client + 4 слоя по 13 узлов = 53 узла. full: рёбра между всеми app-узлами в обе стороны. */
function dense(full) {
  const nodes = [{ id: 'c', type: 'client' }];
  const layers = LAYERS.map((type) => Array.from({ length: 13 }, (_, i) => ({ id: `${type}${i}`, type })));
  for (const l of layers) nodes.push(...l);
  const edges = layers[0].map((n) => ({ from: 'c', to: n.id }));
  const app = layers.flat();
  if (full) {
    for (const a of app) for (const b of app) if (a !== b) edges.push({ from: a.id, to: b.id });
  } else {
    for (let i = 0; i + 1 < layers.length; i++) for (const a of layers[i]) for (const b of layers[i + 1]) edges.push({ from: a.id, to: b.id });
  }
  return { nodes, edges };
}

for (const [name, full] of [['слои полносвязно', false], ['все app-узлы полносвязно', true]]) {
  test(`simulate: 53 узла, ${name} - меньше 1 с и предупреждение too_many_paths`, () => {
    const schema = dense(full);
    assert.equal(schema.nodes.length, 53);
    const t0 = performance.now();
    const sim = simulate(schema, { rps_read: 1000, rps_write: 100 }, catalog);
    const ms = performance.now() - t0;
    assert.ok(ms < 1000, `simulate ${Math.round(ms)} мс`);
    assert.ok(sim.warnings.some((w) => w.code === 'too_many_paths'), JSON.stringify(sim.warnings.map((w) => w.code)));
    const t1 = performance.now();
    const trainer = { id: 't', type: 'schema', requirements: { rps_read: 1000, rps_write: 100 }, rules: [] };
    validate(trainer, schema, catalog);
    assert.ok(performance.now() - t1 < 1000, 'validate целиком меньше 1 с');
  });
}

test('эталонные схемы тренажёров укладываются в бюджет: без too_many_paths, счёт 100', () => {
  const list = allFixtures().filter((t) => t.type === 'schema' && t.reference);
  assert.ok(list.length > 0);
  for (const t of list) {
    const sim = simulate(t.reference, t.requirements, catalog);
    assert.ok(!sim.warnings.some((w) => w.code === 'too_many_paths'), t.id);
    assert.equal(validate(t, t.reference, catalog).score, 100, t.id);
  }
});
