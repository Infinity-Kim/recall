'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Recall, cli } = require('../lib/state');
const { tmpLearner, clock, rm } = require('./helpers');

function setup() {
  const dir = tmpLearner();
  const now = clock();
  const r = new Recall(dir, { now });
  const file = path.join(dir, 'progress', 'plan_overrides.json');
  return { dir, now, r, file, done: () => (r.close(), rm(dir)) };
}

const DAY = { title: 'Перестроенный день: БД', goal: 'Индексы и транзакции', nodes: ['db.indexes'], blocks: [{ kind: 'lesson', title: 'Индексы', minutes: 120, node: 'db.indexes' }, { kind: 'trainer', title: 'Тренажёр', minutes: 60 }] };

test('plan set: день из overrides заменяет curriculum целиком, причина в today()', () => {
  const { r, file, done } = setup();
  try {
    const before = r.today();
    assert.equal(before.plan_source, 'curriculum');
    assert.equal(before.plan_override, null);
    const res = r.planSet(1, DAY, 'JS освоен, время на БД');
    assert.equal(res.source, 'plan_overrides');
    const t = r.today();
    assert.equal(t.title, DAY.title);
    assert.equal(t.goal, DAY.goal);
    assert.equal(t.plan_source, 'plan_overrides');
    assert.equal(t.plan_override.reason, 'JS освоен, время на БД');
    assert.equal(t.plan.minutes, 180);
    assert.deepEqual(t.plan.blocks.map((b) => b.title), ['Индексы', 'Тренажёр']);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(data.version, 1);
    assert.equal(data.days['1'].day, 1);
    assert.equal(data.log.length, 1);
    assert.equal(data.log[0].reason, 'JS освоен, время на БД');
    assert.ok(data.log[0].ts);
    // другие дни - из curriculum
    assert.equal(r.planGet(12).source, 'curriculum');
    assert.equal(r.planGet(1).override.reason, 'JS освоен, время на БД');
  } finally {
    done();
  }
});

test('plan reset возвращает curriculum и пишет log', () => {
  const { r, file, done } = setup();
  try {
    r.planSet(1, DAY, 'проверка');
    const res = r.planReset(1);
    assert.equal(res.removed, true);
    assert.equal(r.today().title, 'Старт: резюме и HTTP');
    assert.equal(r.today().plan_override, null);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(data.days, {});
    assert.deepEqual(data.log.map((e) => e.action), ['set', 'reset']);
    assert.equal(r.planReset(1).removed, false);
  } finally {
    done();
  }
});

test('битый plan_overrides.json: команды plan - ошибка без перезаписи, today - план из curriculum', () => {
  const { r, file, done } = setup();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"days": {');
    assert.throws(() => r.planSet(1, DAY, 'x'), /plan_overrides\.json.*не изменён/);
    assert.throws(() => r.planReset(1), /plan_overrides\.json/);
    assert.throws(() => r.planGet(1), /plan_overrides\.json/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"days": {');
    const t = r.today();
    assert.equal(t.title, 'Старт: резюме и HTTP');
    assert.ok(t.warnings.some((w) => w.includes('plan_overrides.json')));
    fs.writeFileSync(file, '{"days": []}');
    assert.throws(() => r.planSet(1, DAY, 'x'), /не изменён/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"days": []}');
  } finally {
    done();
  }
});

test('plan set проверяет ввод: причина, номер дня, форма дня', () => {
  const { r, file, done } = setup();
  try {
    assert.throws(() => r.planSet(1, DAY, ''), /reason/);
    assert.throws(() => r.planSet(0, DAY, 'x'), /номер дня/);
    assert.throws(() => r.planSet(1, [], 'x'), /объект/);
    assert.throws(() => r.planSet(1, { ...DAY, day: 2 }, 'x'), /day = 2/);
    assert.throws(() => r.planSet(1, { nodes: 'db' }, 'x'), /nodes/);
    assert.equal(fs.existsSync(file), false);
  } finally {
    done();
  }
});

test('CLI: state plan get|set|reset', () => {
  const dir = tmpLearner();
  const now = clock();
  const prev = process.exitCode;
  try {
    const set = cli(['plan', 'set', '3', JSON.stringify(DAY), '--reason', 'ускорить БД'], { dir, now });
    assert.equal(set.day, 3);
    assert.equal(set.override.reason, 'ускорить БД');
    const get = cli(['plan', 'get', '3'], { dir, now });
    assert.equal(get.source, 'plan_overrides');
    assert.equal(get.plan.title, DAY.title);
    const noReason = cli(['plan', 'set', '3', JSON.stringify(DAY)], { dir, now });
    assert.match(noReason.error, /reason/);
    assert.equal(process.exitCode, 2);
    process.exitCode = prev;
    const reset = cli(['plan', 'reset', '3'], { dir, now });
    assert.equal(reset.removed, true);
    assert.equal(cli(['plan', 'get', '3'], { dir, now }).source, null);
  } finally {
    process.exitCode = prev;
    rm(dir);
  }
});
