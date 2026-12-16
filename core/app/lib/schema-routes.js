'use strict';
/**
 * Маршруты app-trainers для сервера (server.js подгружает lib/schema-*.js и берёт export routes).
 * GET  /api/schema/validator  - исходник lib/schema-validate.js для браузера ({source})
 * GET  /api/schema/components - каталог компонентов редактора схем
 * POST /api/schema/validate   - {trainer_id | trainer, schema, reveal?} -> результат проверки,
 *                               сравнение с референсом; для разбора схемы агентом.
 */
const fs = require('node:fs');
const path = require('node:path');
const V = require('./schema-validate.js');

const VALIDATOR = path.join(__dirname, 'schema-validate.js');
const CATALOG = path.join(__dirname, '..', 'public', 'modules', 'schema', 'components.json');

function readCatalog() {
  return JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
}

function badRequest(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

const routes = {
  'GET /api/schema/validator': () => ({ source: fs.readFileSync(VALIDATOR, 'utf8') }),
  'GET /api/schema/components': () => readCatalog(),
  'POST /api/schema/validate': (ctx) => {
    const body = ctx.body || {};
    let trainer = body.trainer;
    if (!trainer && body.trainer_id) trainer = ctx.recall.trainer(body.trainer_id);
    if (!trainer) throw badRequest('нужен trainer_id или trainer');
    if (!body.schema || typeof body.schema !== 'object') throw badRequest('нужна schema: {nodes, edges}');
    const catalog = readCatalog();
    const result = V.validate(trainer, body.schema, catalog, { reveal: body.reveal !== false });
    return { ...result, compare: V.compareWithReference(trainer, body.schema, catalog) };
  },
};

module.exports = { routes };
