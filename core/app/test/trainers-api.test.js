'use strict';
// Маршруты lib/schema-routes.js через настоящий server.start().
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepare } = require('./trainers-harness/serve.js');

test('маршруты тренажёров: библиотеки, каталог, validate, grade, попытка', async (t) => {
  const dir = prepare(fs.mkdtempSync(path.join(os.tmpdir(), 'recall-trainers-')));
  const srv = await require('../server.js').start({ dir, port: 0, quiet: true });
  t.after(async () => {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const get = async (p) => (await fetch(srv.url + p)).json();
  const post = async (p, b) => {
    const r = await fetch(srv.url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    return { status: r.status, body: await r.json() };
  };

  const meta = await get('/api/meta');
  assert.ok(meta.modules.includes('graph') && meta.modules.includes('schema'));
  const g = await get('/api/schema/lib/grade');
  assert.match(g.source, /gradeEstimate/);
  assert.match((await get('/api/schema/lib/validate')).source, /function validate/);
  assert.equal((await fetch(srv.url + '/api/schema/lib/nope')).status, 404);
  assert.ok((await get('/api/schema/components')).components.length >= 22);

  const ref = (await get('/api/trainers/fund-pastebin')).reference;
  const v = await post('/api/schema/validate', { trainer_id: 'fund-pastebin', schema: ref });
  assert.equal(v.status, 200);
  assert.equal(v.body.score, 100);
  assert.ok(v.body.compare.ref);
  assert.equal((await post('/api/schema/validate', { trainer_id: 'fund-pastebin' })).status, 400);

  const tr = await get('/api/trainers/fund-order-migration');
  const gr = await post('/api/schema/grade', { trainer_id: tr.id, submission: { order: tr.items.map((_, i) => i) } });
  assert.equal(gr.body.score, 100);
  assert.equal((await post('/api/schema/grade', { trainer_id: 'fund-pastebin', submission: {} })).status, 400);

  const a = await post('/api/attempts', { trainer_id: 'fund-pastebin', score: 100, submission: ref, violations: [] });
  assert.equal(a.status, 200);
  const list = await get('/api/trainers');
  assert.equal(list.trainers.find((x) => x.id === 'fund-pastebin').best, 1);
});
