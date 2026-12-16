'use strict';
// Находки обхода веба: карточки по узлу, проценты загрузки, плашка нагрузки, итог сценария.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Recall, cli } = require('../lib/state');
const { start } = require('../server');
const { tmpLearner, clock, rm } = require('./helpers');

const view = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'modules', 'schema', 'view.mjs')).href);

function setup() {
  const dir = tmpLearner();
  const now = clock();
  const r = new Recall(dir, { now });
  return { dir, r, now, done: () => (r.close(), rm(dir)) };
}

/** Выбрать дневной лимит новых карточек записями в журнале повторений. */
function spendNewBudget(r, n) {
  const ts = r.snapshot().now.toISOString();
  const ins = r.db.prepare('INSERT INTO review_log (card_id, ts, rating, state_before) VALUES (?, ?, 3, 0)');
  for (let i = 0; i < n; i++) ins.run(`spent-${i}`, ts);
}

test('due --node: только карточки узла, новые закрытого узла - через extraNew', () => {
  const { r, done } = setup();
  try {
    const open = r.due({ node: 'net.http', limit: 100 });
    assert.equal(open.node, 'net.http');
    assert.equal(open.cards.length, 3);
    assert.ok(open.cards.every((c) => c.node === 'net.http'));
    assert.equal(open.new_extra, 0);

    // db.indexes закрыт: в обычной очереди его карточек нет, но тему выбрали явно
    const locked = r.due({ node: 'db.indexes', limit: 100 });
    assert.equal(locked.cards.length, 0);
    assert.equal(locked.new_extra, 3);
    const extra = r.due({ node: 'db.indexes', limit: 100, extraNew: true });
    assert.equal(extra.cards.length, 3);
    assert.ok(extra.cards.every((c) => c.node === 'db.indexes'));
    assert.equal(extra.new_extra, 0);

    // без узла extraNew ничего не меняет
    assert.equal(r.due({ limit: 100, extraNew: true }).cards.length, r.due({ limit: 100 }).cards.length);
  } finally {
    done();
  }
});

test('due --node: после дневного лимита новых узел предлагает новые сверх лимита', () => {
  const { r, now, done } = setup();
  try {
    spendNewBudget(r, 20);
    const d = r.due({ node: 'net.http', limit: 100 });
    assert.equal(d.cards.length, 0);
    assert.equal(d.new_extra, 3);
    assert.equal(r.due({ node: 'net.http', limit: 100, extraNew: true }).cards.length, 3);

    // повторение по сроку приходит по узлу независимо от лимита
    const id = r.due({ node: 'net.http', extraNew: true }).cards[0].id;
    r.review(id, 1);
    now.advance(3600 * 1000);
    const again = r.due({ node: 'net.http', limit: 100 });
    assert.deepEqual(again.cards.map((c) => c.id), [id]);
    assert.equal(again.due_count, 1);
    assert.equal(again.new_extra, 2);
  } finally {
    done();
  }
});

test('CLI due --node и API /api/due?node', async () => {
  const dir = tmpLearner();
  try {
    const c = cli(['due', '--node', 'db.indexes', '--extra-new'], { dir });
    assert.equal(c.cards.length, 3);
    assert.equal(cli(['due', '--node=db.indexes'], { dir }).new_extra, 3);
    assert.ok(cli(['help'], { dir }).commands['due [--limit N] [--node id] [--extra-new]']);

    const app = await start({ dir, port: 0, quiet: true, pollMs: 100 });
    try {
      const get = async (p) => (await fetch(app.url + p)).json();
      const a = await get('/api/due?limit=100&node=net.http');
      assert.ok(a.cards.length > 0 && a.cards.every((x) => x.node === 'net.http'));
      assert.equal((await get('/api/due?limit=100&node=db.indexes')).cards.length, 0);
      assert.equal((await get('/api/due?limit=100&node=db.indexes&extra_new=1')).cards.length, 3);
      assert.ok((await get('/api/due?limit=100')).cards.some((x) => x.node !== 'net.http'));
    } finally {
      await app.close();
    }
  } finally {
    rm(dir);
  }
});

test('utilText: одинаковая загрузка на узле и в плашке, выше 999 % - кратность', async () => {
  const { utilText } = await view();
  assert.equal(utilText(0.42), '42 %');
  assert.equal(utilText(2.6), '260 %');
  assert.equal(utilText(9.99), '999 %');
  assert.equal(utilText(26), 'x26');
  assert.equal(utilText(10.4), 'x10');
  assert.equal(utilText(1234.5), `x${(1235).toLocaleString('ru-RU')}`);
  assert.equal(utilText(Infinity), 'x∞');
  assert.equal(utilText(null), '-');
});

test('badgePlacement: плашка нагрузки не закрывает узлы у верхнего края', async () => {
  const { badgePlacement } = await view();
  const badge = { w: 400, h: 22 };
  const canvas = { w: 900, h: 500 };
  assert.deepEqual(badgePlacement({ badge, canvas, nodes: [{ x: 100, y: 200, w: 156, h: 86 }] }), { pos: 'top', dy: 0 });
  // узел у верхнего края, снизу свободно - плашка уходит вниз
  assert.deepEqual(badgePlacement({ badge, canvas, nodes: [{ x: 100, y: 12, w: 156, h: 86 }] }), { pos: 'bottom', dy: 0 });
  // узел справа от плашки не мешает
  assert.equal(badgePlacement({ badge, canvas, nodes: [{ x: 500, y: 12, w: 156, h: 86 }] }).pos, 'top');
  // заняты оба края - вид сдвигается вниз под плашку
  const both = badgePlacement({ badge, canvas, nodes: [{ x: 100, y: 12, w: 156, h: 86 }, { x: 100, y: 440, w: 156, h: 86 }] });
  assert.equal(both.pos, 'top');
  assert.equal(both.dy, 10 + 22 + 6 - 12);
});

test('scenarioReview: при ошибке итог показывает верный вариант и почему', async () => {
  const { scenarioReview } = await view();
  const steps = [
    { situation: 'Лаг реплики', options: [{ text: 'Читать с мастера', correct: true, why: 'свежие данные' }, { text: 'Перезапустить', why: 'лаг вернётся' }] },
    { situation: 'Пик записи', options: [{ text: 'Очередь', correct: true, why: 'сглаживает пик' }, { text: 'Ещё реплика' }] },
  ];
  const [wrong, right] = scenarioReview(steps, [1, 0]);
  assert.equal(wrong.ok, false);
  assert.deepEqual(wrong.picked, { text: 'Перезапустить', why: 'лаг вернётся' });
  assert.deepEqual(wrong.right, [{ text: 'Читать с мастера', why: 'свежие данные' }]);
  assert.equal(right.ok, true);
  assert.deepEqual(right.right, []);
  const [skipped] = scenarioReview(steps, []);
  assert.equal(skipped.picked, null);
  assert.equal(skipped.right.length, 1);
});
