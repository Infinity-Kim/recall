'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate, simulate, compareWithReference, exportSchema, normalizeSchema, findCycles } = require('../lib/schema-validate.js');
const { catalog, fixture, allFixtures, s } = require('./trainers-helpers.js');

const near = (a, b, tol = 0.5) => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`);

test('эталон 1 (простая): весь поток проходит lb -> сервис -> primary', () => {
  const t = fixture('pastebin');
  const sim = simulate(t.reference, t.requirements, catalog);
  near(sim.nodes.lb.rps, 1600);
  near(sim.nodes.s.rps, 1600);
  near(sim.nodes.db.rps_read, 1500);
  near(sim.nodes.db.rps_write, 100);
  near(sim.nodes.s.util, 0.4, 0.001);
  assert.equal(sim.bottleneck, 's');
  assert.deepEqual(sim.p99_read_path, ['c', 'lb', 's', 'db']);
  assert.ok(sim.p99_read_ms < t.requirements.p99_ms);
  const res = validate(t, t.reference, catalog);
  assert.equal(res.score, 100);
  assert.deepEqual(res.violations, []);
});

test('эталон 2 (кэш и реплики): промахи на реплики, запись на primary, репликация - нагрузка', () => {
  const t = fixture('news-feed');
  const sim = simulate(t.reference, t.requirements, catalog);
  near(sim.nodes.k.rps_read, 30000);
  near(sim.nodes.r.rps_read, 3000);        // 10 % промахов
  near(sim.nodes.r.rps_repl, 2000);        // 1 000 записей x 2 экземпляра
  near(sim.nodes.p.rps_write, 1000);
  near(sim.nodes.p.rps_read, 0);
  assert.equal(sim.writes_to_replica.length, 0);
  assert.equal(sim.uncached_sql_reads.length, 0);
  assert.ok(sim.replica_lag_ms > 50, 'лаг растёт с загрузкой реплики');
  // p99 считается по пути промаха: промахов 10 % > 1 %
  assert.deepEqual(sim.p99_read_path, ['c', 'lb', 's', 'k', 'r']);
  const res = validate(t, t.reference, catalog);
  assert.equal(res.score, 100, JSON.stringify(res.violations));
});

test('эталон 2: без кэша реплики перегружены и правило capacity падает', () => {
  const t = fixture('news-feed');
  const ref = structuredClone(t.reference);
  ref.nodes = ref.nodes.filter((n) => n.type !== 'cache');
  ref.edges = ref.edges.filter((e) => e.to !== 'k');
  const res = validate(t, ref, catalog);
  assert.equal(res.sim.bottleneck, 'r');
  assert.ok(res.sim.nodes.r.overloaded);
  const ids = res.violations.map((v) => v.rule_id);
  for (const id of ['r1', 'r2', 'r7']) assert.ok(ids.includes(id), id);
  assert.ok(res.violations.find((v) => v.rule_id === 'r7').nodes.includes('r'));
});

test('эталон 2: hit-ratio узла влияет на поток в БД', () => {
  const t = fixture('news-feed');
  const ref = structuredClone(t.reference);
  ref.nodes.find((n) => n.id === 'k').props = { hit_ratio: 0.5 };
  const sim = simulate(ref, t.requirements, catalog);
  near(sim.nodes.r.rps_read, 15000);
  assert.ok(sim.nodes.r.overloaded);
});

test('эталон 3 (очередь): запись асинхронна, воркеры пишут в primary', () => {
  const t = fixture('orders-queue');
  const sim = simulate(t.reference, t.requirements, catalog);
  near(sim.nodes.q.rps_write, 3000);
  near(sim.nodes.w.rps_write, 3000);
  near(sim.nodes.p.rps_write, 3000);
  near(sim.nodes.r.rps_read, 2000);
  near(sim.nodes.r.rps_repl, 6000);
  // путь записи для клиента заканчивается на очереди
  assert.equal(sim.p99_write_path.at(-1), 'q');
  assert.ok(sim.p99_write_ms < 100);
  const res = validate(t, t.reference, catalog);
  assert.equal(res.score, 100, JSON.stringify(res.violations));
});

test('эталон 3: одна реплика перегружена репликацией, один воркер - SPOF и перегруз', () => {
  const t = fixture('orders-queue');
  const ref = structuredClone(t.reference);
  ref.nodes.find((n) => n.id === 'r').instances = 1;
  ref.nodes.find((n) => n.id === 'w').instances = 1;
  const res = validate(t, ref, catalog);
  assert.ok(res.sim.nodes.r.overloaded);
  assert.ok(res.sim.nodes.w.overloaded);
  const ids = res.violations.map((v) => v.rule_id);
  assert.ok(ids.includes('r5'));
  assert.ok(ids.includes('r6'));
  assert.ok(res.score < 100);
});

test('граничный: пустая схема - счёт 0 и ошибка empty', () => {
  const t = fixture('pastebin');
  const res = validate(t, { nodes: [], edges: [] }, catalog);
  assert.equal(res.score, 0);
  assert.equal(res.ok, false);
  assert.ok(res.structure.some((w) => w.code === 'empty'));
  assert.ok(res.structure.some((w) => w.code === 'no_client'));
  assert.doesNotThrow(() => validate(t, null, catalog));
  assert.doesNotThrow(() => validate(null, undefined, catalog));
});

test('граничный: цикл не вешает симуляцию и попадает в предупреждения', () => {
  const sch = s('c:client lb:lb a:service b:service db:db_primary', 'c>lb lb>a a>b b>a b>db');
  const g = normalizeSchema(sch, catalog);
  assert.equal(findCycles(g).length, 1);
  const res = validate({ requirements: { rps_read: 100, rps_write: 10 }, rules: [{ id: 'c', kind: 'capacity' }] }, sch, catalog);
  assert.ok(res.structure.some((w) => w.code === 'cycle'));
  // репликация primary <-> replica циклом не считается
  assert.equal(findCycles(normalizeSchema(s('p:db_primary r:db_replica', 'p>r r>p'), catalog)).length, 0);
});

test('граничный: изолированный узел, висячее ребро, неизвестный тип, петля', () => {
  const sch = s('c:client s:service*2 db:db_primary x:cache', 'c>s s>db');
  sch.edges.push({ from: 's', to: 'ghost' }, { from: 's', to: 's' });
  sch.nodes.push({ id: 'u', type: 'teleport' });
  const res = validate({ requirements: { rps_read: 10 } }, sch, catalog);
  const codes = res.structure.map((w) => w.code);
  for (const c of ['isolated', 'dangling_edge', 'unknown_type', 'self_loop']) assert.ok(codes.includes(c), c);
  assert.ok(res.structure.find((w) => w.code === 'isolated' && w.nodes.includes('x')));
});

test('граничный: очередь без потребителя и тупик балансировщика', () => {
  const sim = simulate(s('c:client lb:lb s:service q:queue', 'c>lb lb>s s>q'), { rps_read: 0, rps_write: 100 }, catalog);
  assert.ok(sim.warnings.some((w) => w.code === 'queue_no_consumer'));
  const sim2 = simulate(s('c:client lb:lb', 'c>lb'), { rps_read: 100 }, catalog);
  assert.ok(sim2.warnings.some((w) => w.code === 'dead_end'));
  assert.equal(sim2.served.read, 0);
});

test('шарды делят чтение и запись, side-узлы не получают трафик', () => {
  const sim = simulate(s('c:client s:service*4 a:db_shard b:db_shard m:monitoring', 'c>s s>a s>b s>m'), { rps_read: 4000, rps_write: 1000 }, catalog);
  near(sim.nodes.a.rps, 2500);
  near(sim.nodes.b.rps, 2500);
  near(sim.nodes.m.rps, 0);
});

test('LLM-цепочка: агент - fan-out в модель и инструменты, лимит модели - узкое место', () => {
  const sim = simulate(s('c:client ag:agent*4 gw:llm_gateway llm:llm_api t:tool_server v:vector_db', 'c>ag ag>gw gw>llm ag>t ag>v'), { rps_read: 20, rps_write: 0 }, catalog);
  near(sim.nodes.llm.rps, 20);
  near(sim.nodes.t.rps, 20);
  assert.equal(sim.bottleneck, 'llm');
  assert.ok(sim.p99_read_ms > 4000);
});

test('сравнение с референсом и экспорт', () => {
  const t = fixture('news-feed');
  const mine = s('c:client lb:lb s:service*20 db:db_primary', 'c>lb lb>s s>db');
  const cmp = compareWithReference(t, mine, catalog);
  assert.deepEqual(cmp.missing_types.sort(), ['cache', 'db_replica']);
  assert.ok(cmp.fewer_instances.includes('lb'));
  assert.equal(cmp.ref.overloaded, 0);
  assert.ok(cmp.mine.overloaded > 0);
  const res = validate(t, mine, catalog);
  const exp = exportSchema(t, mine, res);
  assert.equal(exp.trainer_id, 'fund-news-feed');
  assert.equal(exp.schema.nodes.length, 4);
  assert.equal(exp.result.score, res.score);
  assert.doesNotThrow(() => JSON.stringify(exp));
});

test('фикстуры по формату договора, у schema-эталонов счёт 100', () => {
  const list = allFixtures();
  assert.ok(list.length >= 5);
  const types = new Set(list.map((t) => t.type));
  for (const ty of ['schema', 'estimate', 'scenario', 'order']) assert.ok(types.has(ty), ty);
  for (const t of list) {
    assert.ok(t.id && t.title && Array.isArray(t.nodes) && t.turn, t.id);
    if (t.type === 'schema') {
      assert.ok(t.brief && t.requirements && t.rules.length && t.reference && t.debrief, t.id);
      for (const p of t.palette) assert.ok(catalog.components.some((c) => c.id === p), `${t.id}: ${p}`);
      for (const e of t.reference.edges) assert.ok(catalog.protocols.includes(e.protocol), `${t.id}: ${e.protocol}`);
      assert.equal(validate(t, t.reference, catalog).score, 100, t.id);
    }
    if (t.type === 'estimate') for (const q of t.questions) assert.ok(q.ask && typeof q.answer === 'number' && q.tolerance > 0 && q.explain);
    if (t.type === 'scenario') for (const st of t.steps) assert.ok(st.options.some((o) => o.correct) && st.options.every((o) => o.why));
    if (t.type === 'order') assert.ok(t.items.length >= 3 && t.explain);
  }
});
