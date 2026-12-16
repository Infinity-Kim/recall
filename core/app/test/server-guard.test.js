'use strict';
// Защита сервера: битые %-последовательности, Host, Origin, Content-Type, имена библиотек.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('../server');
const { tmpLearner, rm } = require('./helpers');

/** Сырой запрос: путь уходит как есть (как curl --path-as-is), заголовки - целиком наши. */
function raw(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

const JSON_CT = { 'content-type': 'application/json' };

test('битая %-последовательность: 400, процесс жив', async () => {
  const dir = tmpLearner();
  const app = await start({ dir, port: 0, quiet: true });
  try {
    assert.equal((await raw(app.port, 'GET', '/%E0%A4%A')).status, 400);
    assert.equal((await raw(app.port, 'GET', '/%')).status, 400);
    assert.equal((await raw(app.port, 'GET', '/api/node/%E0%A4%A')).status, 400);
    assert.equal((await raw(app.port, 'GET', '/api/trainers/%ZZ')).status, 400);
    assert.equal((await raw(app.port, 'GET', '/')).status, 200);
    assert.equal((await raw(app.port, 'GET', '/api/node/db.indexes')).status, 200);
  } finally {
    await app.close();
    rm(dir);
  }
});

test('Host: только localhost, 127.0.0.1, [::1] со своим портом', async () => {
  const dir = tmpLearner();
  const app = await start({ dir, port: 0, quiet: true });
  const p = app.port;
  try {
    for (const host of [`localhost:${p}`, `127.0.0.1:${p}`, `[::1]:${p}`, `LOCALHOST:${p}`]) {
      assert.equal((await raw(p, 'GET', '/api/health', { host })).status, 200, host);
    }
    for (const host of [`evil.example:${p}`, `127.0.0.1:${p + 1}`, 'localhost', `127.0.0.1.evil.example:${p}`, `localhost:${p}.evil`]) {
      assert.equal((await raw(p, 'GET', '/api/health', { host })).status, 403, host);
    }
    assert.equal((await raw(p, 'GET', '/', { host: `evil.example:${p}` })).status, 403);
    assert.equal((await raw(p, 'GET', '/api/stream', { host: `evil.example:${p}` })).status, 403);
  } finally {
    await app.close();
    rm(dir);
  }
});

test('не-GET: Content-Type application/json и Origin свой или пустой, иначе 403', async () => {
  const dir = tmpLearner();
  const app = await start({ dir, port: 0, quiet: true });
  const p = app.port;
  const ev = JSON.stringify({ kind: 'guard.test' });
  try {
    assert.equal((await raw(p, 'POST', '/api/events', JSON_CT, ev)).status, 200);
    assert.equal((await raw(p, 'POST', '/api/events', { 'content-type': 'application/json; charset=utf-8' }, ev)).status, 200);
    assert.equal((await raw(p, 'POST', '/api/events', { 'content-type': 'text/plain' }, ev)).status, 403);
    assert.equal((await raw(p, 'POST', '/api/events', { 'content-type': 'application/x-www-form-urlencoded' }, ev)).status, 403);
    assert.equal((await raw(p, 'POST', '/api/events', {}, ev)).status, 403);
    for (const origin of [`http://localhost:${p}`, `http://127.0.0.1:${p}`]) {
      assert.equal((await raw(p, 'POST', '/api/events', { ...JSON_CT, origin }, ev)).status, 200, origin);
    }
    for (const origin of ['http://evil.example', `http://localhost:${p + 1}`, `https://localhost:${p}`, 'null']) {
      assert.equal((await raw(p, 'POST', '/api/events', { ...JSON_CT, origin }, ev)).status, 403, origin);
    }
    assert.equal((await raw(p, 'DELETE', '/api/tracker/1', { 'content-type': 'text/plain' })).status, 403);
    // запрещённые запросы ничего не записали
    const evs = JSON.parse((await raw(p, 'GET', '/api/events?kind=guard.test')).text).events;
    assert.equal(evs.length, 4);
    // GET без Content-Type и с чужим Origin не блокируется (чтение, CORS не открыт)
    assert.equal((await raw(p, 'GET', '/api/health', { origin: 'http://evil.example' })).status, 200);
  } finally {
    await app.close();
    rm(dir);
  }
});

test('GET /api/schema/lib/:name: имена из прототипа - 404', async () => {
  const dir = tmpLearner();
  const app = await start({ dir, port: 0, quiet: true });
  try {
    for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      assert.equal((await raw(app.port, 'GET', `/api/schema/lib/${name}`)).status, 404, name);
    }
    assert.equal((await raw(app.port, 'GET', '/api/schema/lib/grade')).status, 200);
  } finally {
    await app.close();
    rm(dir);
  }
});
