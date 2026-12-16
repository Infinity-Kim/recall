'use strict';
// Алгоритмы графа знаний (public/modules/graph/graph-core.mjs): уровни, раскладка, путь к цели, ego, фильтр.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { bigGraph } = require('./trainers-harness/gen-graph.js');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'modules', 'graph', 'graph-core.mjs')).href);

const small = {
  sections: [{ id: 'net', title: 'Сеть', order: 1 }, { id: 'db', title: 'БД', order: 2 }],
  nodes: [
    { id: 'a', title: 'HTTP', section: 'net', turn: 1, status: 'mastered' },
    { id: 'b', title: 'gRPC', section: 'net', turn: 2, status: 'available' },
    { id: 'c', title: 'SQL', section: 'db', turn: 1, status: 'learning' },
    { id: 'd', title: 'Индексы', section: 'db', turn: 1, status: 'locked' },
    { id: 'e', title: 'Репликация', section: 'db', turn: 2, status: 'locked' },
    { id: 'x', title: 'Без секции', section: 'zzz', turn: 3, status: 'available' },
  ],
  edges: [
    { from: 'a', to: 'b', type: 'requires' },
    { from: 'c', to: 'd' },
    { from: 'd', to: 'e', type: 'requires' },
    { from: 'a', to: 'e', type: 'requires' },
    { from: 'b', to: 'c', type: 'related' },
    { from: 'e', to: 'ghost', type: 'requires' },
  ],
};

test('уровни: длиннейший путь по requires, related не влияет, цикл не вешает', async () => {
  const G = await load();
  const idx = G.buildIndex(small);
  const l = G.levels(idx);
  assert.deepEqual(['a', 'b', 'c', 'd', 'e', 'x'].map((id) => l.get(id)), [0, 1, 0, 1, 2, 0]);
  const cyc = G.buildIndex({ sections: [], nodes: [{ id: 'p' }, { id: 'q' }, { id: 'r' }], edges: [{ from: 'p', to: 'q' }, { from: 'q', to: 'r' }, { from: 'r', to: 'p' }] });
  const lc = G.levels(cyc);
  assert.equal(lc.size, 3);
});

test('раскладка: стрелки requires идут слева направо, узлы не перекрываются, полосы секций', async () => {
  const G = await load();
  const idx = G.buildIndex(small);
  const lay = G.layout(idx);
  for (const e of idx.edges.filter((x) => (x.type || 'requires') === 'requires')) assert.ok(lay.pos.get(e.from).x < lay.pos.get(e.to).x, `${e.from}->${e.to}`);
  assert.deepEqual(lay.bands.map((b) => b.id), ['net', 'db', '_other']);
  for (const [id, p] of lay.pos) {
    const band = lay.bands.find((b) => b.id === p.section);
    assert.ok(p.y >= band.y && p.y + lay.opts.nodeH <= band.y + band.h, id);
  }
});

test('большой граф 260 узлов: без перекрытий, разумные размеры, быстро', async () => {
  const G = await load();
  const g = bigGraph(260, 7);
  const idx = G.buildIndex(g);
  const t0 = Date.now();
  const lay = G.layout(idx);
  assert.ok(Date.now() - t0 < 500, 'раскладка дольше 500 мс');
  assert.equal(lay.pos.size, 260);
  const seen = new Set();
  for (const p of lay.pos.values()) {
    const key = `${p.x}|${p.y}`;
    assert.ok(!seen.has(key), 'два узла в одной точке');
    seen.add(key);
  }
  for (const e of idx.edges.filter((x) => (x.type || 'requires') === 'requires')) assert.ok(lay.pos.get(e.from).x < lay.pos.get(e.to).x);
  assert.ok(lay.width < 6000 && lay.height < 9000, `${lay.width}x${lay.height}`);
});

test('путь к цели: все пререквизиты по порядку, цель последней, следующий шаг', async () => {
  const G = await load();
  const idx = G.buildIndex(small);
  const st = (id) => idx.byId.get(id).status;
  const p = G.prereqPath(idx, 'e', st);
  assert.deepEqual(p.steps.map((x) => x.id), ['a', 'c', 'd', 'e']);
  assert.ok(p.steps[3].target);
  assert.equal(p.todo, 3);
  assert.equal(p.next, 'c');
  assert.equal(G.prereqPath(idx, 'nope').total, 0);
  assert.deepEqual([...G.ancestors(idx, 'e')].sort(), ['a', 'c', 'd']);
  assert.deepEqual([...G.descendants(idx, 'a')].sort(), ['b', 'e']);
});

test('ego: соседи по любым рёбрам на 1 и 2 шага', async () => {
  const G = await load();
  const idx = G.buildIndex(small);
  assert.deepEqual([...G.ego(idx, 'b', 1)].sort(), ['a', 'b', 'c']);
  assert.deepEqual([...G.ego(idx, 'b', 2)].sort(), ['a', 'b', 'c', 'd', 'e']);
});

test('фильтр: виток, секции, сегодня, статус, поиск', async () => {
  const G = await load();
  const n = small.nodes[2];
  assert.ok(G.matches(n, {}));
  assert.ok(G.matches(n, { turn: 1 }));
  assert.ok(!G.matches(n, { turn: 2 }));
  assert.ok(G.matches(n, { sections: new Set(['db']) }));
  assert.ok(!G.matches(n, { sections: new Set(['net']) }));
  assert.ok(!G.matches(n, { today: true }, { today: new Set(['a']) }));
  assert.ok(G.matches(n, { today: true }, { today: new Set(['c']) }));
  assert.ok(G.matches(n, { statuses: new Set(['learning']) }));
  assert.ok(G.matches(n, { q: 'sq' }));
  assert.ok(!G.matches(n, { q: 'grpc' }));
  assert.equal(G.fitLabel('Очень длинное название темы про репликацию', 100), 'Очень длинное…');
});
