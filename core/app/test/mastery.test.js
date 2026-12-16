'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeMastery, MASTERED, normScore } = require('../lib/mastery');
const fsrs = require('../lib/fsrs');

const graph = {
  nodes: [
    { id: 'a', competencies: ['x'] },
    { id: 'b', competencies: ['y'] },
    { id: 'c' },
  ],
  edges: [
    { from: 'a', to: 'b', type: 'requires' },
    { from: 'b', to: 'c', type: 'related' },
  ],
};
const now = new Date('2026-12-16T09:00:00Z');

test('без активности: корень available, зависимый locked, related не блокирует', () => {
  const m = computeMastery({ graph, now });
  assert.equal(m.get('a').status, 'available');
  assert.equal(m.get('b').status, 'locked');
  assert.deepEqual(m.get('b').blocked_by, ['a']);
  assert.equal(m.get('c').status, 'available');
});

test('компетенция без наблюдений - не сигнал; с наблюдениями - сигнал', () => {
  let m = computeMastery({ graph, competencies: { x: { p_known: 0.95, observations: 0 } }, now });
  assert.equal(m.get('a').mastery, 0);
  m = computeMastery({ graph, competencies: { x: { p_known: 0.95, observations: 3 } }, now });
  assert.equal(m.get('a').status, 'mastered');
  assert.equal(m.get('b').status, 'available');
});

test('карточка, повторённая 1 раз на Good, ещё не делает узел освоенным', () => {
  const card = fsrs.review(null, 3, new Date(now.getTime() - 3600000)).card;
  const m = computeMastery({ graph, cards: [{ id: 'k1', node: 'c' }], cardStates: new Map([['k1', card]]), now });
  assert.ok(m.get('c').mastery < 0.5, String(m.get('c').mastery));
  assert.equal(m.get('c').status, 'learning');
});

test('тренажёр 0..100 нормируется, частичный результат - learning', () => {
  const m = computeMastery({ graph, trainers: [{ id: 't', nodes: ['a'] }], trainerBest: new Map([['t', 50]]), now });
  assert.equal(m.get('a').mastery, 0.5);
  assert.equal(m.get('a').status, 'learning');
  assert.equal(m.get('b').status, 'locked');
});

test('карточки: свежие повторения дают высокую retrievability, веса перенормируются', () => {
  const card = fsrs.review(null, 4, new Date(now.getTime() - 3600000)).card;
  const m = computeMastery({
    graph,
    cards: [{ id: 'k1', node: 'a' }, { id: 'k2', node: 'a' }],
    cardStates: new Map([['k1', card], ['k2', card]]),
    trainers: [{ id: 't', nodes: ['a'] }],
    trainerBest: new Map([['t', 100]]),
    now,
  });
  assert.ok(m.get('a').mastery >= MASTERED, String(m.get('a').mastery));
  assert.equal(m.get('a').cards.reviewed, 2);
  assert.equal(m.get('a').status, 'mastered');
});

test('score из БД в шкале 0..100: 1 - это 1 %, а не 100 %', () => {
  const m = computeMastery({ graph, trainers: [{ id: 't', nodes: ['a'] }], trainerBest: new Map([['t', 1]]), now });
  assert.equal(m.get('a').mastery, 0.01);
  assert.equal(normScore(100), 1);
  assert.equal(normScore(80), 0.8);
  assert.equal(normScore(null), null);
  assert.equal(normScore(250), 1);
});

test('цикл и петля по requires: замыкающее ребро не блокирует, предупреждение в errors', () => {
  const g = {
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
    edges: [
      { from: 'a', to: 'b', type: 'requires' },
      { from: 'b', to: 'c', type: 'requires' },
      { from: 'c', to: 'a', type: 'requires' },
      { from: 'd', to: 'd' },
    ],
  };
  const m = computeMastery({ graph: g, now });
  assert.equal(m.get('a').status, 'available', 'ребро c -> a замыкает цикл и не учитывается');
  assert.deepEqual(m.get('a').prereqs, []);
  assert.equal(m.get('b').status, 'locked');
  assert.equal(m.get('c').status, 'locked');
  assert.equal(m.get('d').status, 'available', 'петля d -> d не блокирует');
  assert.equal(m.errors.length, 2);
  assert.ok(m.errors.some((e) => /c -> a/.test(e) && /цикл/.test(e)));
  assert.ok(m.errors.some((e) => /петля/.test(e) && /\bd\b/.test(e)));
  // без циклов - без предупреждений
  assert.deepEqual(computeMastery({ graph, now }).errors, []);
});

test('цикл по requires в графе обучалки попадает в errors снимка', () => {
  const { Recall } = require('../lib/state');
  const { tmpLearner, rm } = require('./helpers');
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = tmpLearner();
  const f = path.join(dir, 'learning/graph.json');
  const g = JSON.parse(fs.readFileSync(f, 'utf8'));
  const req = g.edges.find((e) => (e.type || 'requires') === 'requires');
  g.edges.push({ from: req.to, to: req.from, type: 'requires' });
  fs.writeFileSync(f, JSON.stringify(g));
  const r = new Recall(dir);
  try {
    const gs = r.graphState();
    assert.ok(gs.errors.some((e) => /замыкает цикл/.test(e)), JSON.stringify(gs.errors));
    assert.ok(r.health().errors.some((e) => /замыкает цикл/.test(e)));
  } finally {
    r.close();
    rm(dir);
  }
});
