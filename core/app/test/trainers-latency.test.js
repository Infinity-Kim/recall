'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate, normalizeSchema, simulate, checkRule } = require('../lib/schema-validate.js');
const { catalog, s } = require('./trainers-helpers.js');

const REQ = { rps_read: 1000, rps_write: 100, p99_ms: 100 };
const fast = s('c:client lb:lb s:service*2 db:db_primary', 'c>lb lb>s s>db:sql');
const slowReq = { ...REQ, rps_read: 3500 };

function one(rule, schema, requirements = REQ, turn) {
  const g = normalizeSchema(schema, catalog);
  return checkRule(rule, g, simulate(g, requirements, catalog), { requirements, turn });
}

test('latency max_ms: нарушение, если p99 чтения при x1 выше порога', () => {
  const rule = { kind: 'latency', max_ms: 100 };
  assert.equal(one(rule, fast).ok, true);
  const bad = one(rule, fast, slowReq);
  assert.equal(bad.ok, false);
  assert.match(bad.details[0].message, /p99 чтения \d+ мс при цели 100 мс/);
  const sim = simulate(normalizeSchema(fast, catalog), slowReq, catalog);
  assert.equal(one({ kind: 'latency', max_ms: Math.ceil(sim.p99_read_ms) }, fast, slowReq).ok, true);
});

test('latency path write: сравнивает p99 записи', () => {
  const sim = simulate(normalizeSchema(fast, catalog), REQ, catalog);
  assert.ok(sim.p99_write_ms > 0);
  assert.equal(one({ kind: 'latency', max_ms: sim.p99_write_ms + 1, path: 'write' }, fast).ok, true);
  const bad = one({ kind: 'latency', max_ms: sim.p99_write_ms - 1, path: 'write' }, fast);
  assert.equal(bad.ok, false);
  assert.match(bad.details[0].message, /p99 записи/);
  // max_ms из params тоже работает, старый params.p99_ms - как раньше
  assert.equal(one({ kind: 'latency', params: { max_ms: sim.p99_write_ms - 1, path: 'write' } }, fast).ok, false);
  assert.equal(one({ kind: 'latency', params: { p99_ms: 100 } }, fast, slowReq).ok, false);
});

test('latency from_turn: на витке ниже - не в счёте, только подсказка; с витка - действует', () => {
  const rules = [
    { id: 'cap', kind: 'requires_component', params: { type: 'lb' } },
    { id: 'lat', kind: 'latency', max_ms: 1, from_turn: 2, message: 'p99 чтения не выше 1 мс', hint: 'убери лишние хопы' },
  ];
  const t1 = validate({ turn: 1, rules, requirements: REQ }, fast, catalog);
  assert.equal(t1.score, 100);
  assert.deepEqual(t1.violations, []);
  assert.deepEqual(t1.passed, ['cap']);
  assert.equal(t1.deferred.length, 1);
  assert.equal(t1.deferred[0].rule_id, 'lat');
  assert.equal(t1.deferred[0].from_turn, 2);
  assert.equal(t1.deferred[0].would_pass, false);
  assert.equal(t1.deferred[0].hint, 'убери лишние хопы');
  // без turn у тренажёра - виток 1
  assert.equal(validate({ rules, requirements: REQ }, fast, catalog).deferred.length, 1);
  for (const turn of [2, 3]) {
    const t = validate({ turn, rules, requirements: REQ }, fast, catalog);
    assert.equal(t.score, 50, `виток ${turn}`);
    assert.deepEqual(t.violations.map((v) => v.rule_id), ['lat']);
    assert.deepEqual(t.deferred, []);
  }
});
