'use strict';
/**
 * Веб-приложение обучалки: статика public/ + REST /api/* + SSE /api/stream.
 * Без зависимостей: node:http, node:sqlite. Запуск: node recall-core/bin/recall.js serve
 * или напрямую: node core/app/server.js --dir <обучалка> [--port 4317]
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Recall, UserError, STAGES } = require('./lib/state');

const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};
const MAX_BODY = 2 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'слишком большой запрос'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'тело запроса - не JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** decodeURIComponent без исключения: битая %-последовательность -> HttpError 400. */
function decodePath(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new HttpError(400, 'битая %-последовательность в адресе');
  }
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** Host - только localhost, 127.0.0.1 или [::1] со своим портом (защита от DNS rebinding). */
function hostAllowed(host, port) {
  if (!host) return false;
  const h = String(host).toLowerCase();
  return LOCAL_HOSTS.some((x) => h === `${x}:${port}`);
}

/** Origin - нет заголовка или своя страница http://localhost|127.0.0.1|[::1]:порт. */
function originAllowed(origin, port) {
  if (origin === undefined) return true;
  return LOCAL_HOSTS.some((x) => String(origin).toLowerCase() === `http://${x}:${port}`);
}

function isJsonType(ct) {
  return String(ct || '').split(';')[0].trim().toLowerCase() === 'application/json';
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodePath(pathname);
  } catch (e) {
    return sendJson(res, e.status, { error: e.message });
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type': MIME['.txt'] }).end('не найдено');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'content-length': st.size,
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

/** Подключаемые маршруты app-trainers: lib/schema-*.js с export routes = {'METHOD /api/...': (ctx) => result}. */
function loadPluginRoutes() {
  const routes = [];
  const libDir = path.join(__dirname, 'lib');
  let files = [];
  try {
    files = fs.readdirSync(libDir).filter((f) => /^schema-.*\.js$/.test(f));
  } catch {}
  for (const f of files) {
    try {
      const mod = require(path.join(libDir, f));
      if (mod && mod.routes && typeof mod.routes === 'object') {
        for (const [key, fn] of Object.entries(mod.routes)) {
          const [method, pattern] = key.split(/\s+/);
          if (typeof fn !== 'function' || !pattern) continue;
          routes.push({ method: method.toUpperCase(), ...compile(pattern), fn, from: f });
        }
      }
    } catch (e) {
      console.error(`[recall] не загрузился lib/${f}: ${e.message}`);
    }
  }
  return routes;
}

function compile(pattern) {
  const keys = [];
  const re = new RegExp(
    '^' +
      pattern.replace(/\/:([a-zA-Z_]+)/g, (_, k) => {
        keys.push(k);
        return '/([^/]+)';
      }) +
      '/?$'
  );
  return { re, keys, pattern };
}

function buildRoutes(r) {
  const R = [];
  const add = (method, pattern, fn) => R.push({ method, ...compile(pattern), fn });
  const q = (ctx, k, d) => ctx.query.get(k) ?? d;

  add('GET', '/api/health', () => r.health());
  add('GET', '/api/today', () => r.today());
  add('GET', '/api/due', (c) => r.due({ limit: Number(q(c, 'limit', 50)), node: q(c, 'node') || null, extraNew: ['1', 'true'].includes(q(c, 'extra_new', '')) }));
  add('POST', '/api/review', (c) => r.review(c.body?.card_id, c.body?.rating));
  add('GET', '/api/cards', (c) => r.cardsList({ node: q(c, 'node') }));
  add('POST', '/api/cards', (c) => r.cardsAdd(c.body));
  add('GET', '/api/graph', () => r.graphState());
  add('GET', '/api/node/:id', (c) => r.node(c.params.id));
  add('GET', '/api/trainers', () => r.trainersList());
  add('GET', '/api/trainers/:id', (c) => r.trainer(c.params.id));
  add('GET', '/api/attempts', (c) => r.attempts({ trainer: q(c, 'trainer'), limit: Number(q(c, 'limit', 100)) }));
  add('POST', '/api/attempts', (c) => {
    const { trainer_id, ...rest } = c.body || {};
    return r.attemptAdd(trainer_id, rest);
  });
  add('GET', '/api/tracker', (c) => r.trackerList({ stage: q(c, 'stage') }));
  add('POST', '/api/tracker', (c) => r.trackerAdd(c.body));
  add('PATCH', '/api/tracker/:id', (c) => r.trackerUpdate(c.params.id, c.body || {}));
  add('POST', '/api/tracker/:id/move', (c) => r.trackerMove(c.params.id, c.body?.stage));
  add('DELETE', '/api/tracker/:id', (c) => r.trackerRemove(c.params.id));
  add('GET', '/api/funnel', () => r.funnel());
  add('GET', '/api/interview', (c) => r.interviewList({ track: q(c, 'track'), node: q(c, 'node'), level: q(c, 'level') }));
  add('GET', '/api/interview/next', (c) => r.interviewNext({ track: q(c, 'track'), node: q(c, 'node'), limit: Number(q(c, 'limit', 1)) }));
  add('GET', '/api/interview/:id', (c) => r.interviewShow(c.params.id));
  add('POST', '/api/interview/:id/grade', (c) => r.interviewGrade(c.params.id, c.body?.grade, c.body?.feedback, c.body?.answer));
  add('GET', '/api/events', (c) => r.events({ kind: q(c, 'kind'), limit: Number(q(c, 'limit', 50)) }));
  add('POST', '/api/events', (c) => r.event(c.body?.kind, c.body?.payload));
  add('GET', '/api/progress', () => r.progress());
  add('GET', '/api/readiness', () => r.readiness());
  add('GET', '/api/plan/:day', (c) => r.planGet(c.params.day));
  add('GET', '/api/growth', (c) => r.growth({ limit: Number(q(c, 'limit', 20)) }));
  add('GET', '/api/livecoding', () => r.livecodingList());
  add('GET', '/api/livecoding/:id', (c) => r.livecodingShow(c.params.id));
  add('POST', '/api/mistakes/seed', (c) => r.seedMistakes(c.body));
  add('POST', '/api/reflection', (c) => r.reflectionAdd(c.body));
  add('GET', '/api/offer-plan', () => ({ markdown: r.content.offerPlan() }));
  add('GET', '/api/files/progress', () => r.content.progressAll());
  add('GET', '/api/meta', () => ({ stages: STAGES, dir: r.dir, modules: listModules() }));
  return R;
}

function listModules() {
  const dir = path.join(PUBLIC, 'modules');
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'index.js')))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Запустить сервер.
 * @param {{dir: string, port?: number, host?: string, now?: () => Date, pollMs?: number, quiet?: boolean}} opts
 * @returns {Promise<{url: string, port: number, server: http.Server, recall: Recall, close: () => Promise<void>}>}
 */
async function start({ dir, port = 4317, host = '127.0.0.1', now, pollMs = 1000, quiet = false, strictPort = false } = {}) {
  if (!dir) throw new Error('start({dir}) - нужен путь к обучалке');
  const recall = new Recall(dir, { now });
  const routes = [...buildRoutes(recall), ...loadPluginRoutes()];
  const clients = new Set();

  const broadcast = (msg) => {
    const data = `event: change\ndata: ${JSON.stringify({ ts: Date.now(), ...msg })}\n\n`;
    for (const c of clients) c.write(data);
  };

  // Слежение: файлы обучалки (агент правит) и БД (CLI агента пишет из другого процесса)
  let sig = recall.content.signature();
  let dataVersion = recall.db.prepare('PRAGMA data_version').get().data_version;
  const timer = setInterval(() => {
    try {
      const sources = [];
      const s = recall.content.signature();
      if (s !== sig) {
        sig = s;
        sources.push('files');
      }
      const dv = recall.db.prepare('PRAGMA data_version').get().data_version;
      if (dv !== dataVersion) {
        dataVersion = dv;
        sources.push('db');
      }
      if (sources.length) broadcast({ sources, origin: 'disk' });
    } catch (e) {
      if (!quiet) console.error('[recall] слежение:', e.message);
    }
  }, pollMs);
  timer.unref();

  const server = http.createServer(async (req, res) => {
    const port = server.address().port;
    if (!hostAllowed(req.headers.host, port)) return sendJson(res, 403, { error: 'Host не разрешён: только localhost, 127.0.0.1, [::1]' });
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return sendJson(res, 400, { error: 'битый адрес' });
    }
    const pathname = url.pathname;
    if (pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      res.write(`event: hello\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'метод не разрешён' });
      return serveStatic(req, res, pathname);
    }
    try {
      const safe = req.method === 'GET' || req.method === 'HEAD';
      if (!safe) {
        if (!originAllowed(req.headers.origin, port)) throw new HttpError(403, 'Origin не разрешён');
        if (!isJsonType(req.headers['content-type'])) throw new HttpError(403, 'нужен Content-Type: application/json');
      }
      const body = safe ? null : await readBody(req);
      let matched = null;
      let methodMismatch = false;
      for (const rt of routes) {
        const m = rt.re.exec(pathname);
        if (!m) continue;
        if (rt.method !== req.method) {
          methodMismatch = true;
          continue;
        }
        matched = { rt, params: Object.fromEntries(rt.keys.map((k, i) => [k, decodePath(m[i + 1])])) };
        break;
      }
      if (!matched) throw new HttpError(methodMismatch ? 405 : 404, methodMismatch ? 'метод не разрешён' : `нет маршрута ${pathname}`);
      const ctx = { params: matched.params, query: url.searchParams, body, recall, dir: recall.dir, req };
      const result = await matched.rt.fn(ctx);
      if (req.method !== 'GET') broadcast({ sources: ['db'], origin: req.headers['x-client-id'] || 'api', route: matched.rt.pattern });
      sendJson(res, 200, result ?? { ok: true });
    } catch (e) {
      const status = e.status || (e instanceof UserError || e instanceof SyntaxError ? 400 : 500);
      if (status >= 500 && !quiet) console.error('[recall]', e);
      sendJson(res, status, { error: e.message });
    }
  });

  let bound = port;
  for (let attempt = 0; ; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(bound, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      break;
    } catch (e) {
      if (e.code === 'EADDRINUSE' && !strictPort && port !== 0 && attempt < 10) {
        bound += 1;
        continue;
      }
      clearInterval(timer);
      recall.close();
      throw e;
    }
  }
  const actual = server.address().port;
  const url = `http://${host === '0.0.0.0' ? 'localhost' : host}:${actual}`;
  if (!quiet) console.log(`recall: ${url}  (обучалка: ${recall.dir})`);

  const close = () =>
    new Promise((resolve) => {
      clearInterval(timer);
      for (const c of clients) c.end();
      clients.clear();
      server.close(() => {
        recall.close();
        resolve();
      });
      server.closeAllConnections?.();
    });

  return { url, port: actual, server, recall, close, broadcast };
}

module.exports = { start };

if (require.main === module) {
  const { parseArgs } = require('./lib/state');
  const a = parseArgs(process.argv.slice(2));
  start({ dir: a.dir || process.cwd(), port: a.port ? Number(a.port) : 4317, host: a.host || '127.0.0.1' }).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
