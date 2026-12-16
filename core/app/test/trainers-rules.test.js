'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate, normalizeSchema, simulate, checkRule, RULE_KINDS } = require('../lib/schema-validate.js');
const { catalog, s } = require('./trainers-helpers.js');

const REQ = { rps_read: 1000, rps_write: 100 };
function one(rule, schema, requirements = REQ) {
  const g = normalizeSchema(schema, catalog);
  const sim = simulate(g, requirements, catalog);
  return checkRule(rule, g, sim, { requirements });
}
const base = 'c:client lb:lb s:service*2 db:db_primary';
const baseE = 'c>lb lb>s s>db:sql';

test('каталог покрывает все компоненты договора', () => {
  const ids = catalog.components.map((c) => c.id);
  for (const id of ['client', 'cdn', 'dns', 'lb', 'api_gateway', 'service', 'worker', 'cache', 'db_primary', 'db_replica', 'db_shard', 'queue', 'stream', 'object_storage', 'search', 'vector_db', 'llm_api', 'llm_gateway', 'agent', 'tool_server', 'scheduler', 'monitoring']) {
    assert.ok(ids.includes(id), id);
  }
  for (const c of catalog.components) {
    assert.ok(c.about && c.title && c.role, c.id);
    assert.equal(typeof c.stateful, 'boolean', c.id);
    assert.equal(typeof c.can_spof, 'boolean', c.id);
  }
  assert.deepEqual(catalog.protocols.sort(), ['amqp', 'grpc', 'http', 'kafka', 'mcp', 'redis', 's3', 'sql', 'websocket']);
});

test('requires_component: min считает экземпляры', () => {
  const rule = { kind: 'requires_component', params: { type: 'db_replica', min: 2 } };
  assert.equal(one(rule, s(base, baseE)).ok, false);
  assert.equal(one(rule, s(base + ' r:db_replica', baseE + ' db>r')).ok, false);
  assert.equal(one(rule, s(base + ' r:db_replica*2', baseE + ' db>r')).ok, true);
  assert.equal(one(rule, s(base + ' r1:db_replica r2:db_replica', baseE + ' db>r1 db>r2')).ok, true);
  assert.equal(one({ kind: 'requires_component', params: { type: 'lb' } }, s(base, baseE)).ok, true);
});

test('no_spof: экземпляры, параллельный узел, реплика у primary', () => {
  const rule = { kind: 'no_spof', params: { type: 'service' } };
  assert.equal(one(rule, s('c:client s:service db:db_primary', 'c>s s>db')).ok, false);
  assert.equal(one(rule, s('c:client s:service*2 db:db_primary', 'c>s s>db')).ok, true);
  assert.equal(one(rule, s('c:client lb:lb s1:service s2:service db:db_primary', 'c>lb lb>s1 lb>s2 s1>db s2>db')).ok, true);
  const prim = { kind: 'no_spof', params: { type: 'db_primary' } };
  const r = one(prim, s(base, baseE));
  assert.equal(r.ok, false);
  assert.deepEqual(r.details[0].nodes, ['db']);
  assert.equal(one(prim, s(base + ' r:db_replica', baseE + ' db>r')).ok, true);
  // нет узлов типа - нечему быть SPOF
  assert.equal(one({ kind: 'no_spof', params: { type: 'cache' } }, s(base, baseE)).ok, true);
});

test('path: прямой путь и путь через via_type', () => {
  assert.equal(one({ kind: 'path', params: { from_type: 'client', to_type: 'db_primary' } }, s(base, baseE)).ok, true);
  assert.equal(one({ kind: 'path', params: { from_type: 'client', to_type: 'db_primary' } }, s(base, 'c>lb lb>s')).ok, false);
  const via = { kind: 'path', params: { from_type: 'service', via_type: 'queue', to_type: 'db_primary' } };
  assert.equal(one(via, s(base, baseE)).ok, false);
  assert.equal(one(via, s(base + ' q:queue w:worker*2', 'c>lb lb>s s>q q>w w>db')).ok, true);
  // направление важно
  assert.equal(one({ kind: 'path', params: { from_type: 'db_primary', to_type: 'client' } }, s(base, baseE)).ok, false);
  assert.equal(one({ kind: 'path', params: { from_type: 'queue', to_type: 'db_primary' } }, s(base, baseE)).ok, false);
});

test('forbid_edge: находит запрещённое ребро и подсвечивает его', () => {
  const rule = { kind: 'forbid_edge', params: { from_type: 'client', to_type: 'db_primary' } };
  assert.equal(one(rule, s(base, baseE)).ok, true);
  const r = one(rule, s(base, baseE + ' c>db'));
  assert.equal(r.ok, false);
  assert.deepEqual(r.details[0].edges, ['c>db']);
});

test('edge_protocol: один протокол или список', () => {
  const rule = { kind: 'edge_protocol', params: { from_type: 'service', to_type: 'db_primary', protocol: 'sql' } };
  assert.equal(one(rule, s(base, baseE)).ok, true);
  assert.equal(one(rule, s(base, 'c>lb lb>s s>db:http')).ok, false);
  // без протокола берётся протокол по умолчанию цели (sql)
  assert.equal(one(rule, s(base, 'c>lb lb>s s>db')).ok, true);
  const list = { kind: 'edge_protocol', params: { from_type: 'service', to_type: 'queue', protocol: ['amqp', 'kafka'] } };
  assert.equal(one(list, s('c:client s:service q:queue', 'c>s s>q:kafka')).ok, true);
  assert.equal(one(list, s('c:client s:service q:queue', 'c>s s>q:grpc')).ok, false);
});

test('capacity: перегруз узла и тупик трафика', () => {
  const rule = { kind: 'capacity', params: {} };
  assert.equal(one(rule, s(base, baseE)).ok, true);
  const hot = one(rule, s(base, baseE), { rps_read: 9000, rps_write: 500 });
  assert.equal(hot.ok, false);
  const nodes = hot.details.flatMap((d) => d.nodes || []);
  assert.ok(nodes.includes('db'), 'БД 9 500 rps > 5 000');
  assert.ok(nodes.includes('s'), 'сервис 9 500 > 4 000');
  const dead = one(rule, s('c:client lb:lb', 'c>lb'));
  assert.equal(dead.ok, false, 'lb без детей: трафик дальше не идёт');
  assert.match(dead.details[0].message, /тупик/);
  const lost = one(rule, s('c:client lb:lb s:service k:cache', 'c>lb lb>s s>k'), { rps_read: 1000, rps_write: 0 });
  assert.equal(lost.ok, false, 'промахи кэша некуда отдать');
  assert.match(lost.details[0].message, /чтение обслужено/);
});

test('writes_to_primary: запись в реплику, нет primary, обратная репликация', () => {
  const rule = { kind: 'writes_to_primary', params: {} };
  assert.equal(one(rule, s(base, baseE)).ok, true);
  const toRepl = one(rule, s('c:client s:service*2 r:db_replica', 'c>s s>r'));
  assert.equal(toRepl.ok, false);
  assert.deepEqual(toRepl.details[0].nodes, ['r']);
  assert.equal(one(rule, s('c:client s:service', 'c>s')).ok, false, 'запись никуда не дошла');
  // сервис читает с реплики, пишет в primary
  assert.equal(one(rule, s(base + ' r:db_replica', baseE + ' s>r db>r')).ok, true);
  const rev = one(rule, s(base + ' r:db_replica', baseE + ' s>r r>db'));
  assert.equal(rev.ok, false);
  assert.match(rev.details.map((d) => d.message).join(' '), /репликация/);
});

test('read_from_cache_first: нет кэша, кэш не подключён, чтение мимо кэша, cache-aside и read-through', () => {
  const rule = { kind: 'read_from_cache_first', params: {} };
  assert.equal(one(rule, s(base, baseE)).ok, false);
  assert.equal(one(rule, s(base + ' k:cache', baseE)).ok, false);
  assert.equal(one(rule, s(base + ' k:cache', baseE + ' s>k')).ok, true, 'cache-aside');
  assert.equal(one(rule, s('c:client s:service*2 k:cache db:db_primary', 'c>s s>k k>db')).ok, true, 'read-through');
  // второй сервис читает из БД мимо кэша
  const bypass = one(rule, s('c:client lb:lb s:service s2:service k:cache db:db_primary', 'c>lb lb>s lb>s2 s>k s>db s2>db'));
  assert.equal(bypass.ok, false);
  assert.deepEqual(bypass.details[0].nodes, ['db']);
});

test('latency: p99 чтения против цели', () => {
  const rule = { kind: 'latency', params: { p99_ms: 100 } };
  assert.equal(one(rule, s(base, baseE)).ok, true);
  const slow = one(rule, s(base, baseE), { rps_read: 3500, rps_write: 100 });
  assert.equal(slow.ok, false, 'сервис на 90 % загрузки растит p99');
});

test('неизвестное правило пропускается с предупреждением и не влияет на счёт', () => {
  const res = validate({ rules: [{ id: 'x', kind: 'magic', params: {} }], requirements: REQ }, s(base, baseE), catalog);
  assert.equal(res.score, 100);
  assert.ok(res.structure.some((w) => w.code === 'unknown_rule'));
});

test('все виды правил договора реализованы', () => {
  for (const k of ['requires_component', 'no_spof', 'path', 'forbid_edge', 'edge_protocol', 'capacity', 'writes_to_primary', 'read_from_cache_first']) {
    assert.ok(RULE_KINDS.includes(k), k);
    const r = one({ kind: k, params: { type: 'lb', from_type: 'client', to_type: 'lb', protocol: 'http' } }, s(base, baseE));
    assert.ok(!r.skipped, k);
  }
});

test('счёт и hint: вес правил, hint скрыт при reveal=false', () => {
  const trainer = {
    requirements: REQ,
    rules: [
      { id: 'a', kind: 'requires_component', params: { type: 'cache' }, message: 'нет кэша', hint: 'добавь кэш', weight: 3 },
      { id: 'b', kind: 'requires_component', params: { type: 'lb' } },
    ],
  };
  const r = validate(trainer, s(base, baseE), catalog);
  assert.equal(r.score, 25);
  assert.equal(r.violations[0].message, 'нет кэша');
  assert.equal(r.violations[0].hint, 'добавь кэш');
  assert.equal(validate(trainer, s(base, baseE), catalog, { reveal: false }).violations[0].hint, undefined);
  assert.deepEqual(r.passed, ['b']);
});
