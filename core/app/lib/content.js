'use strict';
/**
 * Чтение доменных файлов обучалки с кэшем по mtime.
 * graph.json (или сборка learning/graph.parts/*.json, если graph.json ещё нет),
 * learning/cards/*.json, learning/interview-bank.json, trainers/*.json,
 * learning/curriculum.json, learning/offer-plan.md, progress/*.json.
 */
const fs = require('node:fs');
const path = require('node:path');
const { readJsonSafe, listFiles } = require('./util');

const cache = new Map(); // file -> {mtimeMs, size, value}

function statSig(file) {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

function cachedJson(file, fallback) {
  const sig = statSig(file);
  if (sig == null) return { value: fallback, missing: true };
  const hit = cache.get(file);
  if (hit && hit.sig === sig) return hit.res;
  const res = readJsonSafe(file, fallback);
  cache.set(file, { sig, res });
  return res;
}

function cachedText(file) {
  const sig = statSig(file);
  if (sig == null) return null;
  const hit = cache.get(file);
  if (hit && hit.sig === sig) return hit.res;
  const res = fs.readFileSync(file, 'utf8');
  cache.set(file, { sig, res });
  return res;
}

function mergeGraphs(parts) {
  const out = { version: 1, sections: [], nodes: [], edges: [] };
  const sec = new Map();
  const nodes = new Map();
  const edgeKeys = new Set();
  for (const g of parts) {
    if (!g || typeof g !== 'object') continue;
    for (const s of g.sections || []) if (s && s.id && !sec.has(s.id)) sec.set(s.id, s);
    for (const n of g.nodes || []) if (n && n.id && !nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of g.edges || []) {
      if (!e || !e.from || !e.to) continue;
      const k = `${e.from}>${e.to}>${e.type || 'requires'}`;
      if (!edgeKeys.has(k)) {
        edgeKeys.add(k);
        out.edges.push(e);
      }
    }
  }
  out.sections = [...sec.values()];
  out.nodes = [...nodes.values()];
  return out;
}

class Content {
  constructor(dir) {
    this.dir = path.resolve(dir);
  }

  p(...xs) {
    return path.join(this.dir, ...xs);
  }

  /** Граф знаний. errors - проблемы разбора. */
  graph() {
    const errors = [];
    const main = cachedJson(this.p('learning', 'graph.json'), null);
    if (main.error) errors.push(main.error);
    const partsDir = this.p('learning', 'graph.parts');
    const parts = listFiles(partsDir).map((f) => {
      const r = cachedJson(path.join(partsDir, f), null);
      if (r.error) errors.push(r.error);
      return r.value;
    });
    let g = main.value;
    let source = 'learning/graph.json';
    if (!g) {
      g = mergeGraphs(parts);
      source = parts.length ? 'learning/graph.parts/*.json' : null;
    } else if (parts.length) {
      // graph.json главнее; узлы и рёбра частей, которых в нём ещё нет, добавляются
      const before = (g.nodes || []).length + (g.edges || []).length;
      g = mergeGraphs([g, ...parts]);
      if (g.nodes.length + g.edges.length > before) source = 'learning/graph.json + graph.parts';
    }
    const graph = {
      version: g.version || 1,
      sections: Array.isArray(g.sections) ? g.sections : [],
      nodes: Array.isArray(g.nodes) ? g.nodes.filter((n) => n && n.id) : [],
      edges: Array.isArray(g.edges) ? g.edges.filter((e) => e && e.from && e.to) : [],
    };
    return { graph, source, errors };
  }

  /** Все карточки: массив + индекс по id. */
  cards() {
    const errors = [];
    const dir = this.p('learning', 'cards');
    const list = [];
    const byId = new Map();
    for (const f of listFiles(dir)) {
      const r = cachedJson(path.join(dir, f), []);
      if (r.error) {
        errors.push(r.error);
        continue;
      }
      const arr = Array.isArray(r.value) ? r.value : Array.isArray(r.value?.cards) ? r.value.cards : [];
      for (const c of arr) {
        if (!c || !c.id) continue;
        if (byId.has(c.id)) {
          errors.push(`карточка ${c.id} повторяется (${f})`);
          continue;
        }
        const card = { ...c, type: c.type || 'qa', _file: f };
        byId.set(c.id, card);
        list.push(card);
      }
    }
    return { list, byId, errors };
  }

  interviewBank() {
    const r = cachedJson(this.p('learning', 'interview-bank.json'), []);
    const arr = Array.isArray(r.value) ? r.value : Array.isArray(r.value?.questions) ? r.value.questions : [];
    return { list: arr.filter((q) => q && q.id), errors: r.error ? [r.error] : [] };
  }

  trainers() {
    const errors = [];
    const dir = this.p('trainers');
    const list = [];
    for (const f of listFiles(dir)) {
      const r = cachedJson(path.join(dir, f), null);
      if (r.error) {
        errors.push(r.error);
        continue;
      }
      const arr = Array.isArray(r.value) ? r.value : r.value ? [r.value] : [];
      for (const t of arr) if (t && t.id) list.push({ ...t, _file: f });
    }
    return { list, errors };
  }

  curriculum() {
    const r = cachedJson(this.p('learning', 'curriculum.json'), null);
    return { value: r.value, errors: r.error ? [r.error] : [] };
  }

  /** Задачи лайвкодинга: livecoding/<id>/README.md (+ необязательный meta.json). */
  livecoding() {
    const root = this.p('livecoding');
    let dirs = [];
    try {
      dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('_'));
    } catch {
      return [];
    }
    const out = [];
    for (const d of dirs.map((x) => x.name).sort()) {
      const readme = cachedText(path.join(root, d, 'README.md'));
      if (readme == null) continue;
      const meta = cachedJson(path.join(root, d, 'meta.json'), {}).value || {};
      const h1 = /^#\s+(.+)$/m.exec(readme);
      const para = readme
        .split(/\n\s*\n/)
        .map((x) => x.trim())
        .find((x) => x && !x.startsWith('#') && !x.startsWith('```'));
      out.push({
        id: d,
        title: meta.title || (h1 ? h1[1].trim() : d),
        summary: meta.summary || (para ? para.replace(/`/g, '').replace(/\s+/g, ' ').slice(0, 220) : null),
        nodes: Array.isArray(meta.nodes) ? meta.nodes : [],
        day: meta.day ?? null,
        level: meta.level ?? null,
        path: `livecoding/${d}`,
        readme,
      });
    }
    return out;
  }

  offerPlan() {
    return cachedText(this.p('learning', 'offer-plan.md'));
  }

  /** progress/<name>.json */
  progress(name, fallback = null) {
    const r = cachedJson(this.p('progress', `${name}.json`), fallback);
    return r.value ?? fallback;
  }

  /** Список progress/*.json с содержимым. */
  progressAll() {
    const out = {};
    for (const f of listFiles(this.p('progress'))) out[f.replace(/\.json$/, '')] = this.progress(f.replace(/\.json$/, ''));
    return out;
  }

  /** Компетенции без служебных и шаблонных ключей. */
  competencies() {
    const raw = this.progress('competencies', {}) || {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith('_') || k.startsWith('{{')) continue;
      if (v && typeof v === 'object' && typeof v.p_known === 'number') out[k] = v;
    }
    return out;
  }

  /** Подпись состояния файлов для отслеживания изменений. */
  signature() {
    const parts = [];
    const walk = (rel, depth = 0) => {
      const abs = this.p(rel);
      let entries;
      try {
        entries = fs.readdirSync(abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const r = path.join(rel, e.name);
        if (e.isDirectory()) {
          if (depth < 3) walk(r, depth + 1);
        } else if (/\.(json|md)$/.test(e.name)) {
          parts.push(`${r}=${statSig(this.p(r))}`);
        }
      }
    };
    walk('learning');
    walk('trainers');
    walk('progress');
    walk('livecoding');
    return parts.sort().join('|');
  }
}

module.exports = { Content, mergeGraphs };
