'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Recall } = require('../lib/state');
const { tmpLearner, clock, rm } = require('./helpers');

function withFunnel(funnel) {
  const dir = tmpLearner();
  const p = path.join(dir, 'learning', 'curriculum.json');
  const cur = JSON.parse(fs.readFileSync(p, 'utf8'));
  cur.funnel = funnel;
  fs.writeFileSync(p, JSON.stringify(cur));
  const r = new Recall(dir, { now: clock() });
  return { r, done: () => (r.close(), rm(dir)) };
}

test('funnel: daily_applications 0 - цель 0, без призыва откликаться', () => {
  const { r, done } = withFunnel({ daily_applications: 0 });
  const f = r.funnel();
  assert.equal(f.daily_target, 0);
  assert.doesNotMatch(f.next_step, /Отправить ещё/);
  done();
});

test('funnel: до start_day цель 0 и шаг про подготовку', () => {
  const { r, done } = withFunnel({ daily_applications: 30, start_day: 31 });
  const f = r.funnel();
  assert.equal(f.daily_target, 0);
  assert.match(f.next_step, /с дня 31/);
  done();
});

test('funnel: без настроек - прежняя цель по умолчанию', () => {
  const { r, done } = withFunnel({});
  assert.ok(r.funnel().daily_target > 0);
  done();
});
