'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough, Writable } = require('node:stream');
const { run, parseNumber, withinTolerance } = require('../term');
const { Recall } = require('../lib/state');
const { tmpLearner, rm } = require('./helpers');

function sink() {
  let text = '';
  const w = new Writable({ write(ch, _e, cb) { text += ch; cb(); } });
  w.text = () => text;
  return w;
}

test('parseNumber и допуск', () => {
  assert.equal(parseNumber('12k'), 12000);
  assert.equal(parseNumber('1,5 млн'), 1500000);
  assert.equal(parseNumber('1 740'), 1740);
  assert.ok(withinTolerance(600, 580, 0.3));
  assert.ok(!withinTolerance(1000, 580, 0.3));
});

test('term.js берёт parseNumber и допуск из schema-grade: одни правила с вебом', () => {
  const G = require('../lib/schema-grade');
  assert.equal(parseNumber, G.parseNumber);
  assert.equal(withinTolerance, G.withinTolerance);
  assert.equal(G.TOLERANCE, 0.25);
  assert.equal(parseNumber('2 млрд'), 2e9);
  assert.equal(parseNumber('2млрд'), 2e9);
  assert.equal(parseNumber('10,000'), 10000);
  assert.equal(parseNumber('1,000,000'), 1e6);
  assert.equal(parseNumber('10,5'), 10.5);
  assert.equal(parseNumber('1,2345'), 1.2345);
  assert.equal(parseNumber('10,00'), 10);
  assert.equal(parseNumber('мусор'), null);
  // допуск по умолчанию 0.25 (без tolerance в вопросе)
  assert.ok(withinTolerance(124, 100));
  assert.ok(!withinTolerance(126, 100));
  assert.ok(!withinTolerance(null, 100));
});

test('терминал: карточка, оценка нагрузки, сценарий, собес пишут в общую БД', async () => {
  const dir = tmpLearner();
  const input = new PassThrough();
  const output = sink();
  const lines = ['1', '', '3', 'q', '3', '600', '1.7k', '4', '1', '1', '2', 'мой ответ', '', '3', 'q'];
  input.end(lines.join('\n') + '\n');
  try {
    await run({ dir, input, output });
    const r = new Recall(dir);
    try {
      assert.equal(r.db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n, 1);
      const att = r.attempts().attempts;
      assert.equal(att.find((a) => a.trainer_id === 'fund-estimate-feed').score, 1);
      assert.equal(att.find((a) => a.trainer_id === 'fund-scenario-replica-lag').score, 1);
      assert.equal(r.db.prepare('SELECT COUNT(*) AS n FROM interview_attempts').get().n, 1);
    } finally {
      r.close();
    }
    assert.match(output.text(), /День 1 из 30/);
  } finally {
    rm(dir);
  }
});
