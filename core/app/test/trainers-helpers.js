'use strict';
// Общие хелперы тестов тренажёров.
const fs = require('node:fs');
const path = require('node:path');

const here = __dirname;
const catalog = JSON.parse(fs.readFileSync(path.join(here, '..', 'public', 'modules', 'schema', 'components.json'), 'utf8'));
function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(here, 'fixtures', `trainers-${name}.json`), 'utf8'));
}
function allFixtures() {
  return fs.readdirSync(path.join(here, 'fixtures')).filter((f) => /^trainers-.*\.json$/.test(f))
    .map((f) => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', f), 'utf8')));
}
// Короткая запись схемы: s('c:client lb:lb s:service*2 db:db_primary', 'c>lb lb>s s>db:sql')
function s(nodesSpec, edgesSpec = '') {
  const nodes = nodesSpec.split(/\s+/).filter(Boolean).map((t) => {
    const [id, rest] = t.split(':');
    const [type, inst] = rest.split('*');
    return { id, type, instances: inst ? Number(inst) : 1 };
  });
  const edges = edgesSpec.split(/\s+/).filter(Boolean).map((t) => {
    const [pair, protocol] = t.split(':');
    const [from, to] = pair.split('>');
    return protocol ? { from, to, protocol } : { from, to };
  });
  return { nodes, edges };
}

module.exports = { catalog, fixture, allFixtures, s };
