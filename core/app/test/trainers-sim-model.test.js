'use strict';
// Модель трафика: асинхронные рёбра, запись в источник правды, роутеры с кэшем и очередью.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate, simulate, normalizeSchema, findCycles } = require('../lib/schema-validate.js');
const { catalog, s } = require('./trainers-helpers.js');

const near = (a, b, tol = 0.5) => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`);
const cycles = (sch) => findCycles(normalizeSchema(sch, catalog));

test('подписка шлюза на шину и ответ клиенту циклом не считаются, синхронный цикл - считается', () => {
  // шлюз публикует в поток и сам на него подписан
  assert.equal(cycles(s('c:client g:service k:stream w:worker', 'c>g g>k k>g k>w')).length, 0);
  // хранилище - очередь - воркер - хранилище: событие о загрузке
  assert.equal(cycles(s('c:client o:object_storage q:queue w:worker', 'c>o o>q q>w w>o')).length, 0);
  // ребро ответа в client
  assert.equal(cycles(s('c:client lb:lb a:service', 'c>lb lb>a a>c')).length, 0);
  assert.equal(cycles(s('c:client a:service b:service', 'c>a a>b b>a')).length, 1);
});

test('доставка из потока обратно в шлюз не даёт предупреждения о цикле и p99 записи кончается на потоке', () => {
  const sch = s('c:client g:service*4 k:stream w:worker*4 d:db_shard*2', 'c>g g>k:kafka k>g:kafka k>w:kafka w>d:sql');
  const res = validate({ requirements: { rps_read: 0, rps_write: 1000 }, rules: [{ id: 'c', kind: 'capacity' }] }, sch, catalog);
  assert.ok(!res.structure.some((w) => w.code === 'cycle'), JSON.stringify(res.structure));
  near(res.sim.nodes.w.rps_write, 1000);
  near(res.sim.nodes.d.rps_write, 1000);
  assert.deepEqual(res.sim.p99_write_path, ['c', 'g', 'k']);
  assert.equal(res.score, 100);
});

test('запись не уходит в LLM: вызов модели учтён в чтении', () => {
  const sim = simulate(s('c:client s:service gw:llm_gateway llm:llm_api*10 q:queue w:worker db:db_primary', 'c>s s>gw gw>llm s>q q>w w>db w>gw'), { rps_read: 20, rps_write: 50 }, catalog);
  near(sim.nodes.llm.rps, 20);
  near(sim.nodes.gw.rps_write, 0);
  near(sim.nodes.q.rps_write, 50);
  near(sim.nodes.db.rps_write, 50);
});

test('производный индекс не получает запись напрямую, если есть SQL; без источника правды - получает', () => {
  const sim = simulate(s('c:client s:service x:search*4 db:db_primary', 'c>s s>x s>db'), { rps_read: 100, rps_write: 50 }, catalog);
  near(sim.nodes.x.rps_write, 0);
  near(sim.nodes.x.rps_read, 100);
  near(sim.nodes.db.rps_write, 50);
  const only = simulate(s('c:client s:service x:search', 'c>s s>x'), { rps_read: 0, rps_write: 50 }, catalog);
  near(only.nodes.x.rps_write, 50);
});

test('CDC: запись в primary с ребром в поток доходит до индексатора и индекса асинхронно', () => {
  const sim = simulate(s('c:client s:service p:db_primary k:stream w:worker*4 x:search*2', 'c>s s>p s>x p>k k>w w>x'), { rps_read: 100, rps_write: 200 }, catalog);
  near(sim.nodes.k.rps_write, 200);
  near(sim.nodes.w.rps_write, 200);
  near(sim.nodes.x.rps_write, 200);
  assert.deepEqual(sim.p99_write_path, ['c', 's', 'p']);
});

test('llm_gateway с кэшем: попадания не идут к модели, очередь учёта получает копию и не делит поток', () => {
  const sch = s('c:client s:service gw:llm_gateway*2 k:cache a:llm_api*10 b:llm_api*10 q:queue w:worker db:db_primary',
    'c>s s>gw gw>k gw>a gw>b gw>q q>w w>db');
  sch.nodes.find((n) => n.id === 'k').props = { hit_ratio: 0.2 };
  const sim = simulate(sch, { rps_read: 100, rps_write: 0 }, catalog);
  near(sim.nodes.k.rps_read, 100);
  near(sim.nodes.a.rps + sim.nodes.b.rps, 80);
  near(sim.nodes.q.rps_write, 100);
  near(sim.nodes.db.rps_write, 100);
  assert.deepEqual(sim.p99_read_path, ['c', 's', 'gw', 'k', 'a']);
});

test('api_gateway с Redis: кэш сбоку (лимит) видит весь поток, весь поток идёт в сервис', () => {
  const sim = simulate(s('c:client g:api_gateway*2 k:cache*2 s:service*10', 'c>g g>k:redis g>s'), { rps_read: 10000, rps_write: 0 }, catalog);
  near(sim.nodes.k.rps_read, 10000);
  near(sim.nodes.s.rps_read, 10000);
  near(sim.served.read, 10000);
});
