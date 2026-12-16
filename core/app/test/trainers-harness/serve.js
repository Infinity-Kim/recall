'use strict';
// Стенд тренажёров: копия фикстуры обучалки + тренажёры из test/fixtures + (опц.) большой граф, затем server.start().
// node test/trainers-harness/serve.js --dir <рабочая папка> [--port 4390] [--big 260]
const fs = require('node:fs');
const path = require('node:path');
const { bigGraph, competencies } = require('./gen-graph.js');

const FIX = path.join(__dirname, '..', 'fixtures');

function prepare(dir, { big = 0 } = {}) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(path.join(FIX, 'base'), dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'trainers'), { recursive: true });
  for (const f of fs.readdirSync(FIX).filter((x) => /^trainers-.*\.json$/.test(x))) {
    const t = JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
    fs.writeFileSync(path.join(dir, 'trainers', `${t.id}.json`), JSON.stringify(t, null, 2));
  }
  if (big) {
    const g = bigGraph(big, 7);
    // узлы тренажёров, чтобы ссылки из карточки узла вели в тренажёры
    const base = JSON.parse(fs.readFileSync(path.join(dir, 'learning', 'graph.json'), 'utf8'));
    for (const s of base.sections) if (!g.sections.some((x) => x.id === s.id)) g.sections.push({ ...s, order: 100 + (s.order || 0) });
    for (const n of base.nodes) if (!g.nodes.some((x) => x.id === n.id)) g.nodes.push(n);
    g.edges.push(...base.edges);
    fs.writeFileSync(path.join(dir, 'learning', 'graph.json'), JSON.stringify(g, null, 1));
    const compFile = path.join(dir, 'progress', 'competencies.json');
    const comp = JSON.parse(fs.readFileSync(compFile, 'utf8'));
    fs.writeFileSync(compFile, JSON.stringify({ ...comp, ...competencies(g, 3) }, null, 1));
  }
  return dir;
}

module.exports = { prepare };

if (require.main === module) {
  const a = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((x) => { const [k, ...v] = x.trim().split(/\s+/); return [k, v.join(' ') || true]; }));
  const dir = prepare(path.resolve(a.dir), { big: Number(a.big || 0) });
  require('../../server.js').start({ dir, port: Number(a.port || 4390), strictPort: true, quiet: false }).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
