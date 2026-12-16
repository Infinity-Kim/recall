'use strict';
/**
 * Маршруты app-trainers для сервера (server.js подгружает lib/schema-*.js и берёт export routes).
 * GET  /api/schema/validator  - исходник lib/schema-validate.js для браузера ({source})
 * GET  /api/schema/lib/:name   - исходник lib/schema-<validate|grade>.js ({name, source})
 * GET  /api/schema/components - каталог компонентов редактора схем
 * POST /api/schema/validate   - {trainer_id | trainer, schema, reveal?} -> результат проверки,
 *                               сравнение с референсом; для разбора схемы агентом.
 * POST /api/schema/grade      - {trainer_id | trainer, submission} -> проверка estimate/scenario/order
 *                               (submission: {answers} | {picks} | {order}).
 */
const fs = require('node:fs');
const path = require('node:path');
const V = require('./schema-validate.js');
const G = require('./schema-grade.js');
const LIBS = { validate: 'schema-validate.js', grade: 'schema-grade.js' };

const VALIDATOR = path.join(__dirname, 'schema-validate.js');
const CATALOG = path.join(__dirname, '..', 'public', 'modules', 'schema', 'components.json');

function readCatalog() {
  return JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
}

function notFound(message) {
  const e = new Error(message);
  e.status = 404;
  return e;
}

function trainerOf(ctx) {
  const body = ctx.body || {};
  if (body.trainer) return body.trainer;
  if (body.trainer_id) return ctx.recall.trainer(body.trainer_id);
  return null;
}

function badRequest(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

const routes = {
  'GET /api/schema/validator': () => ({ source: fs.readFileSync(VALIDATOR, 'utf8') }),
  'GET /api/schema/lib/:name': (ctx) => {
    const file = Object.hasOwn(LIBS, ctx.params.name) ? LIBS[ctx.params.name] : null;
    if (!file) throw notFound(`нет библиотеки ${ctx.params.name}: ${Object.keys(LIBS).join(', ')}`);
    return { name: ctx.params.name, source: fs.readFileSync(path.join(__dirname, file), 'utf8') };
  },
  'GET /api/schema/components': () => readCatalog(),
  'POST /api/schema/validate': (ctx) => {
    const body = ctx.body || {};
    const trainer = trainerOf(ctx);
    if (!trainer) throw badRequest('нужен trainer_id или trainer');
    if (!body.schema || typeof body.schema !== 'object') throw badRequest('нужна schema: {nodes, edges}');
    const catalog = readCatalog();
    const result = V.validate(trainer, body.schema, catalog, { reveal: body.reveal !== false });
    return { ...result, compare: V.compareWithReference(trainer, body.schema, catalog) };
  },
  'POST /api/schema/grade': (ctx) => {
    const trainer = trainerOf(ctx);
    if (!trainer) throw badRequest('нужен trainer_id или trainer');
    if (!['estimate', 'scenario', 'order'].includes(trainer.type)) throw badRequest(`тип ${trainer.type}: для schema - POST /api/schema/validate`);
    return G.grade(trainer, (ctx.body && ctx.body.submission) || {});
  },
};

module.exports = { routes };
