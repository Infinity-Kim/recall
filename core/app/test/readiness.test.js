'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Recall, cli } = require('../lib/state');
const { computeReadiness, simulateOffer, DEFAULT_INTERVIEW } = require('../lib/readiness');
const { start } = require('../server');
const { tmpLearner, clock, rm } = require('./helpers');

function setup() {
  const dir = tmpLearner();
  const r = new Recall(dir, { now: clock() });
  return { dir, r, done: () => (r.close(), rm(dir)) };
}

function graphOf(n, sections = 5) {
  const nodes = [];
  for (let i = 0; i < n; i++) nodes.push({ id: `n${i}`, title: `Тема ${i}`, section: `s${i % sections}`, interview_freq: 1 + (i % 7) });
  return { nodes, sections: Array.from({ length: sections }, (_, i) => ({ id: `s${i}`, title: `Секция ${i}`, order: i })) };
}

test('readiness без файла: веса из interview_freq, дефолты, разбивка и топ', () => {
  const { r, done } = setup();
  try {
    const res = r.readiness();
    assert.equal(res.weight_source, 'graph.interview_freq');
    assert.equal(res.source, null);
    assert.deepEqual(res.interview, DEFAULT_INTERVIEW);
    assert.deepEqual(res.threshold, { ready: 0.85, p_offer: 0.9 });
    assert.equal(res.readiness, 0);
    assert.equal(res.p_offer, 0);
    assert.equal(res.ready, false);
    const graph = r.snapshot().graph;
    assert.equal(res.nodes_weighted, graph.nodes.filter((n) => n.interview_freq > 0).length);
    assert.ok(res.sections.length >= 2);
    assert.ok(res.top_gaps.length > 0 && res.top_gaps.length <= 10);
    for (let i = 1; i < res.top_gaps.length; i++) assert.ok(res.top_gaps[i - 1].gap >= res.top_gaps[i].gap);
  } finally {
    done();
  }
});

test('readiness = sum(w*m)/sum(w), топ по w*(1-m), секции, ready по порогам', () => {
  const graph = { nodes: [{ id: 'a', section: 'x' }, { id: 'b', section: 'x' }, { id: 'c', section: 'y' }], sections: [{ id: 'x', title: 'Икс' }, { id: 'y', title: 'Игрек' }] };
  const mastery = new Map([['a', { mastery: 1 }], ['b', { mastery: 0.5 }], ['c', { mastery: 0 }]]);
  const config = { weights: { a: 2, b: 2, c: 1, ghost: 5, bad: -1 }, threshold: { ready: 0.5, p_offer: 0.1 } };
  const res = computeReadiness({ graph, mastery, config, source: 'learning/readiness.json' });
  assert.equal(res.weight_source, 'readiness.weights');
  assert.equal(res.readiness, 0.6); // (2*1 + 2*0.5 + 0) / 5
  assert.deepEqual(res.top_gaps.map((g) => [g.id, g.gap]), [['b', 1], ['c', 1]]);
  assert.deepEqual(res.sections.map((s) => [s.id, s.title, s.readiness]), [['x', 'Икс', 0.75], ['y', 'Игрек', 0]]);
  assert.ok(res.warnings.some((w) => w.includes('ghost')));
  assert.ok(res.p_offer > 0 && res.p_offer < 1);
  assert.equal(res.ready, res.p_offer >= 0.1);
});

test('p_offer: Монте-Карло совпадает с аналитикой и детерминирован', () => {
  // одна тема, mastery 0.8, 8 вопросов, нужно 6 верных, 4 собеса, хватит одного
  const iv = { loops: 4, questions: 8, pass_ratio: 0.7, offers_needed: 1, runs: 20000 };
  const binom = (n, k) => { let c = 1; for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1); return c; };
  const p = 0.6;
  let pass = 0;
  for (let k = 6; k <= 8; k++) pass += binom(8, k) * p ** k * (1 - p) ** (8 - k);
  const exact = 1 - (1 - pass) ** 4;
  const mc = simulateOffer([1], [p], iv, 7);
  assert.ok(Math.abs(mc - exact) < 0.015, `${mc} vs ${exact}`);
  assert.equal(simulateOffer([1], [p], iv, 7), mc);
  assert.equal(simulateOffer([1, 1], [1, 1], iv, 1), 1);
  assert.equal(simulateOffer([1], [0], iv, 1), 0);
  assert.equal(simulateOffer([1], [1], { ...iv, offers_needed: 5 }, 1), 0);
});

test('p_offer на 113 узлах при 5000 прогонах быстрее 200 мс', () => {
  const graph = graphOf(113);
  const mastery = new Map(graph.nodes.map((n, i) => [n.id, { mastery: (i % 10) / 10 }]));
  computeReadiness({ graph, mastery });
  const t0 = process.hrtime.bigint();
  const res = computeReadiness({ graph, mastery });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(res.interview.runs, 5000);
  assert.ok(ms < 200, `${ms} мс`);
  assert.equal(res.top_gaps.length, 10);
  assert.equal(computeReadiness({ graph, mastery }).p_offer, res.p_offer);
});

test('readiness.json: параметры собеса и веса из файла, битый файл - предупреждение', () => {
  const { dir, r, done } = setup();
  try {
    const ids = r.snapshot().graph.nodes.map((n) => n.id);
    fs.writeFileSync(path.join(dir, 'learning', 'readiness.json'), JSON.stringify({ version: 1, weights: { [ids[0]]: 3, [ids[1]]: 1 }, interview: { loops: 2, questions: 5, runs: 1000 }, threshold: { ready: 0.5 }, notes: 'частоты hh' }));
    const res = r.readiness();
    assert.equal(res.source, 'learning/readiness.json');
    assert.equal(res.nodes_weighted, 2);
    assert.deepEqual(res.interview, { loops: 2, questions: 5, pass_ratio: 0.7, offers_needed: 1, runs: 1000 });
    assert.deepEqual(res.threshold, { ready: 0.5, p_offer: 0.9 });
    assert.equal(res.notes, 'частоты hh');
    fs.writeFileSync(path.join(dir, 'learning', 'readiness.json'), '{oops');
    const bad = r.readiness();
    assert.equal(bad.weight_source, 'graph.interview_freq');
    assert.ok(bad.warnings[0].includes('readiness.json'));
  } finally {
    done();
  }
});

test('CLI state readiness и GET /api/readiness', async () => {
  const dir = tmpLearner();
  try {
    const out = cli(['readiness'], { dir, now: clock() });
    assert.equal(typeof out.readiness, 'number');
    assert.equal(typeof out.p_offer, 'number');
    const app = await start({ dir, port: 0, quiet: true });
    try {
      const res = await fetch(`${app.url}/api/readiness`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.readiness, out.readiness);
      assert.ok(Array.isArray(data.top_gaps));
    } finally {
      await app.close();
    }
  } finally {
    rm(dir);
  }
});
