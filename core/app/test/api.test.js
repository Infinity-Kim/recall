'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { start } = require('../server');
const { cli } = require('../lib/state');
const { tmpLearner, rm } = require('./helpers');

async function req(base, method, p, body) {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, type: res.headers.get('content-type') };
}

/** Ждать событие SSE change, удовлетворяющее pred. */
function waitChange(url, pred, ms = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      r.destroy();
      reject(new Error('нет события change'));
    }, ms);
    const r = http.get(url + '/api/stream', (res) => {
      let buf = '';
      res.on('data', (ch) => {
        buf += ch;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (!/^event: change/m.test(block)) continue;
          const d = JSON.parse(/^data: (.*)$/m.exec(block)[1]);
          if (pred(d)) {
            clearTimeout(timer);
            r.destroy();
            resolve(d);
          }
        }
      });
    });
    r.on('error', () => {});
  });
}

test('API: статика, today, карточки, воронка, собес, ошибки', async () => {
  const dir = tmpLearner();
  const app = await start({ dir, port: 0, quiet: true, pollMs: 100 });
  const u = app.url;
  try {
    const idx = await req(u, 'GET', '/');
    assert.equal(idx.status, 200);
    assert.match(idx.type, /text\/html/);
    assert.match(idx.data, /app\.js/);
    assert.equal((await req(u, 'GET', '/app.js')).status, 200);
    assert.equal((await req(u, 'GET', '/../server.js')).status, 404);

    const t = await req(u, 'GET', '/api/today');
    assert.equal(t.status, 200);
    assert.equal(t.data.day, 1);
    assert.ok(t.data.growth);

    const due = await req(u, 'GET', '/api/due?limit=3');
    assert.equal(due.data.cards.length, 3);
    const rv = await req(u, 'POST', '/api/review', { card_id: due.data.cards[0].id, rating: 4 });
    assert.equal(rv.status, 200);
    assert.equal((await req(u, 'POST', '/api/review', { card_id: 'x', rating: 4 })).status, 400);

    const job = await req(u, 'POST', '/api/tracker', { company: 'Acme', stage: 'applied' });
    assert.equal(job.data.company, 'Acme');
    assert.equal((await req(u, 'POST', `/api/tracker/${job.data.id}/move`, { stage: 'hr' })).data.stage, 'hr');
    assert.equal((await req(u, 'PATCH', `/api/tracker/${job.data.id}`, { notes: 'n' })).data.notes, 'n');
    assert.equal((await req(u, 'GET', '/api/funnel')).data.reached.hr, 1);
    assert.equal((await req(u, 'DELETE', `/api/tracker/${job.data.id}`)).status, 200);

    const iv = await req(u, 'GET', '/api/interview?track=go');
    assert.ok(iv.data.questions.length > 0);
    assert.equal((await req(u, 'POST', `/api/interview/${iv.data.questions[0].id}/grade`, { grade: 3, answer: 'x' })).data.grade, 3);

    assert.equal((await req(u, 'GET', '/api/graph')).data.nodes.length, 14);
    assert.equal((await req(u, 'GET', '/api/node/db.indexes')).data.id, 'db.indexes');
    assert.equal((await req(u, 'GET', '/api/node/nope')).status, 400);
    assert.equal((await req(u, 'GET', '/api/livecoding')).data.tasks.length, 1);
    assert.equal((await req(u, 'POST', '/api/mistakes/seed', [{ mistake: 'q', fix: 'a' }])).data.added.length, 1);
    assert.equal((await req(u, 'POST', '/api/reflection', { text: 'решил сам' })).data.text, 'решил сам');
    const refl = JSON.parse(fs.readFileSync(path.join(dir, 'progress/reflection_log.json'), 'utf8'));
    assert.equal(refl.entries.at(-1).text, 'решил сам');
    assert.ok((await req(u, 'GET', '/api/progress')).data.competencies.length > 0);
    assert.ok(Array.isArray((await req(u, 'GET', '/api/growth')).data.items));
    assert.ok((await req(u, 'GET', '/api/meta')).data.stages.includes('offer'));
    assert.equal((await req(u, 'GET', '/api/nope')).status, 404);
    assert.equal((await req(u, 'PUT', '/api/today')).status, 405);
  } finally {
    await app.close();
    rm(dir);
  }
});

test('SSE: правка файла агентом и запись CLI из другого процесса дают change', async () => {
  const dir = tmpLearner();
  const app = await start({ dir, port: 0, quiet: true, pollMs: 100 });
  try {
    let p = waitChange(app.url, (d) => d.sources.includes('files'));
    await new Promise((r) => setTimeout(r, 150));
    fs.writeFileSync(path.join(dir, 'learning/cards/new.json'), JSON.stringify([{ id: 'n1', front: 'f', back: 'b' }]));
    await p;
    p = waitChange(app.url, (d) => d.sources.includes('db'));
    await new Promise((r) => setTimeout(r, 150));
    cli(['event', 'agent.note', '{"x":1}'], { dir });
    await p;
    assert.ok((await req(app.url, 'GET', '/api/due?limit=100')).data.cards.some((c) => c.id === 'n1'));
  } finally {
    await app.close();
    rm(dir);
  }
});

test('маршруты плагинов schema-*.js подключены', async () => {
  const dir = tmpLearner();
  const app = await start({ dir, port: 0, quiet: true });
  try {
    const r = await req(app.url, 'GET', '/api/schema/components');
    assert.equal(r.status, 200);
  } finally {
    await app.close();
    rm(dir);
  }
});

test('занятый порт - следующий свободный', async () => {
  const dir = tmpLearner();
  const a = await start({ dir, port: 0, quiet: true });
  const b = await start({ dir, port: a.port, quiet: true });
  try {
    assert.notEqual(a.port, b.port);
  } finally {
    await b.close();
    await a.close();
    rm(dir);
  }
});
