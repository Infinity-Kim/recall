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
  return { dir, now, r, done: () => (r.close(), rm(dir)) };
}

test('today: день 1, план на 180 минут, блоки, воронка, рост', () => {
  const { r, done } = setup();
  try {
    const t = r.today();
    assert.equal(t.day, 1);
    assert.equal(t.total, 30);
    assert.equal(t.title, 'Старт: резюме и HTTP');
    assert.equal(t.plan.minutes, 180);
    assert.ok(t.plan.blocks.some((b) => b.kind === 'lesson'));
    assert.deepEqual(t.nodes_today.map((n) => n.id).sort(), ['job.resume', 'net.http']);
    assert.ok(t.review.new > 0);
    assert.equal(t.funnel.daily_target, 5);
    assert.deepEqual(t.growth.items, []);
    assert.equal(t.livecoding.id, 'lru-cache');
  } finally {
    done();
  }
});

test('день плана считается от первой активности и не выходит за 30', () => {
  const { r, now, done } = setup();
  try {
    r.event('session.start', {});
    now.days(11);
    assert.equal(r.today().day, 12);
    assert.equal(r.today().title, 'Нагрузка и метод system design');
    now.days(40);
    const t = r.today();
    assert.equal(t.day, 30);
    assert.ok(t.overdue_days > 0);
  } finally {
    done();
  }
});

test('review: FSRS пишет card_state и review_log, карточка уходит из очереди', () => {
  const { r, done } = setup();
  try {
    const d = r.due();
    const id = d.cards[0].id;
    const res = r.review(id, 3);
    assert.equal(res.state_name, 'review');
    assert.ok(!r.due().cards.some((c) => c.id === id));
    assert.equal(r.db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n, 1);
    assert.throws(() => r.review(id, 7), /1\.\.4/);
    assert.throws(() => r.review('нет-такой', 3), /нет карточки/);
  } finally {
    done();
  }
});

test('cards add: валидация и запись в custom.json, повтор id - обновление', () => {
  const { r, dir, done } = setup();
  try {
    const res = r.cardsAdd([
      { id: 'c-1', node: 'net.http', type: 'qa', front: 'Q', back: 'A' },
      { id: 'c-2', type: 'cloze', front: 'без пропуска' },
      { id: 'db-sql-01', front: 'занят', back: 'x' },
    ]);
    assert.deepEqual(res.added, ['c-1']);
    assert.equal(res.errors.length, 2);
    const again = r.cardsAdd({ id: 'c-1', front: 'Q2', back: 'A2' });
    assert.deepEqual(again.updated, ['c-1']);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'learning/cards/custom.json'), 'utf8'));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].front, 'Q2');
  } finally {
    done();
  }
});

test('seed-mistakes: карточки mistake, журнал ошибок, high первыми, без дублей', () => {
  const { r, dir, done } = setup();
  try {
    const input = [
      { mistake: 'Promise.all отменяет остальные промисы при ошибке?', fix: 'Нет: отклоняется первым reject, остальные продолжают выполняться', priority: 'high', topic: 'async' },
      { mistake: 'Что вернёт fetch на 404?', fix: 'Resolved Response с ok=false; reject только при сетевой ошибке', node: 'net.http' },
      { fix: 'без вопроса' },
    ];
    const res = r.seedMistakes(input);
    assert.equal(res.added.length, 2);
    assert.equal(res.errors.length, 1);
    const again = r.seedMistakes(input.slice(0, 2));
    assert.equal(again.added.length, 0);
    assert.equal(again.updated.length, 2);
    const cards = JSON.parse(fs.readFileSync(path.join(dir, 'learning/cards/mistakes.json'), 'utf8'));
    assert.equal(cards.length, 2);
    assert.ok(cards.every((c) => c.tags.includes('mistake')));
    const log = JSON.parse(fs.readFileSync(path.join(dir, 'progress/mistakes_log.json'), 'utf8'));
    assert.equal(log.entries.length, 2);
    assert.equal(r.due().cards[0].id, res.added[0]);
  } finally {
    done();
  }
});

test('growth: решённый тренажёр, рост компетенции и оценки собеса - факты «было - стало»', () => {
  const { r, dir, now, done } = setup();
  try {
    const compFile = path.join(dir, 'progress/competencies.json');
    const comp = JSON.parse(fs.readFileSync(compFile, 'utf8'));
    comp.scaling = { p_known: 0.3, observations: 1 };
    fs.writeFileSync(compFile, JSON.stringify(comp));
    r.growth();
    r.attemptAdd('fund-estimate-feed', { score: 0.5 });
    r.interviewGrade('iq-net-http-1', 2);
    now.days(2);
    comp.scaling = { p_known: 0.72, observations: 4 };
    fs.writeFileSync(compFile, JSON.stringify(comp));
    r.attemptAdd('fund-estimate-feed', { score: 1 });
    r.interviewGrade('iq-net-http-1', 4);
    const g = r.growth();
    const texts = g.items.map((i) => i.text).join('\n');
    assert.match(texts, /первая попытка 50 %, сейчас 100 %/);
    assert.match(texts, /было 30 %, сейчас 72 %/);
    assert.match(texts, /оценка 2 -> 4/);
    assert.equal(g.summary.trainers_solved, 1);
  } finally {
    done();
  }
});

test('livecoding: список из README, статус из попыток', () => {
  const { r, done } = setup();
  try {
    let l = r.livecodingList();
    assert.equal(l.tasks.length, 1);
    assert.equal(l.tasks[0].title, 'LRU-кэш на Map');
    assert.equal(l.tasks[0].command, 'node --test livecoding/lru-cache');
    assert.equal(l.tasks[0].status, 'new');
    r.attemptAdd('livecoding:lru-cache', { score: 1 });
    l = r.livecodingList();
    assert.equal(l.tasks[0].status, 'solved');
    assert.match(r.growth().items[0].text, /Задача «LRU-кэш на Map»: решил сам/);
  } finally {
    done();
  }
});

test('tracker: стадии, конверсии с учётом отказа после тех-собеса, просрочки', () => {
  const { r, done } = setup();
  try {
    const a = r.trackerAdd({ company: 'A', stage: 'applied' });
    const b = r.trackerAdd({ company: 'B', stage: 'applied', next_action: 'написать HR', next_date: '2026-12-15' });
    r.trackerMove(a.id, 'hr');
    r.trackerMove(a.id, 'tech');
    r.trackerMove(a.id, 'rejected');
    const f = r.funnel();
    assert.equal(f.counts.rejected, 1);
    assert.equal(f.reached.tech, 1);
    assert.equal(f.conversions[0].rate, 0.5);
    assert.equal(f.applied_today, 2);
    assert.equal(f.overdue[0].id, b.id);
    assert.match(f.next_step, /просроченный/);
    assert.throws(() => r.trackerMove(a.id, 'luna'), /stage/);
    assert.throws(() => r.trackerAdd({}), /company/);
  } finally {
    done();
  }
});

test('interview: next по частоте, grade пишет попытку и снижает приоритет', () => {
  const { r, done } = setup();
  try {
    const first = r.interviewNext().questions[0];
    assert.equal(first.id, 'iq-db-idx-1');
    r.interviewGrade(first.id, 4, 'ок', 'ответ');
    assert.notEqual(r.interviewNext().questions[0].id, first.id);
    assert.equal(r.interviewShow(first.id).attempts.length, 1);
    assert.throws(() => r.interviewGrade('nope', 3), /нет вопроса/);
  } finally {
    done();
  }
});

test('graph.parts подмешиваются, если graph.json их ещё не включил', () => {
  const { r, dir, done } = setup();
  try {
    fs.mkdirSync(path.join(dir, 'learning/graph.parts'));
    fs.writeFileSync(path.join(dir, 'learning/graph.parts/js.json'), JSON.stringify({ sections: [{ id: 'js', title: 'JS', order: 9 }], nodes: [{ id: 'js.this_binding', title: 'this', section: 'js', turn: 1 }, { id: 'net.http', title: 'дубль' }], edges: [{ from: 'js.this_binding', to: 'net.http', type: 'related' }] }));
    const g = r.graphState();
    assert.ok(g.nodes.some((n) => n.id === 'js.this_binding'));
    assert.equal(g.nodes.find((n) => n.id === 'net.http').title, 'HTTP и REST');
    assert.match(g.source, /graph\.parts/);
  } finally {
    done();
  }
});

test('cli: возвращает JSON, ошибки - {error} и код 2', () => {
  const dir = tmpLearner();
  try {
    const t = cli(['today'], { dir });
    assert.equal(t.day, 1);
    assert.ok(cli(['help'], { dir }).commands['seed-mistakes <json-file|json>']);
    const add = cli(['tracker', 'add', '{"company":"X"}'], { dir });
    assert.equal(add.company, 'X');
    assert.equal(cli(['tracker', 'move', String(add.id), 'applied'], { dir }).stage, 'applied');
    assert.equal(cli(['attempt', 'add', 'fund-url-shortener', '{"score":80}'], { dir }).score, 0.8);
    assert.equal(cli(['seed-mistakes', '[{"mistake":"q","fix":"a"}]'], { dir }).added.length, 1);
    assert.ok(cli(['node', 'db.indexes'], { dir }).cards.length > 0);
    assert.ok(Array.isArray(cli(['attempts'], { dir }).attempts));
    assert.equal(cli(['interview', 'grade', 'iq-sd-1', '3'], { dir }).grade, 3);
    const prev = process.exitCode;
    const err = cli(['nope'], { dir });
    assert.match(err.error, /неизвестная команда/);
    assert.equal(process.exitCode, 2);
    process.exitCode = prev;
  } finally {
    rm(dir);
  }
});

test('пустая обучалка: ничего не падает', () => {
  const dir = require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(), 'recall-empty-'));
  const r = new Recall(dir);
  try {
    const t = r.today();
    assert.equal(t.day, 1);
    assert.equal(t.nodes_today.length, 0);
    assert.equal(t.livecoding, null);
    assert.equal(r.progress().nodes.total, 0);
    assert.deepEqual(r.livecodingList().tasks, []);
  } finally {
    r.close();
    rm(dir);
  }
});
