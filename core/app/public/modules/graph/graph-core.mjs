// Алгоритмы графа знаний без DOM: индексы, уровни, раскладка по секциям, ego-вид, путь к цели, фильтры.
// ES-модуль: браузер - import из index.js, Node-тесты - await import().

export const STATUSES = ['locked', 'available', 'learning', 'mastered'];

const edgeType = (e) => e.type || 'requires';

/** Индексы графа: узлы по id, requires-рёбра в обе стороны, соседи по любым рёбрам. */
export function buildIndex(graph) {
  const nodes = (graph && graph.nodes) || [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const reqIn = new Map(nodes.map((n) => [n.id, []]));
  const reqOut = new Map(nodes.map((n) => [n.id, []]));
  const adj = new Map(nodes.map((n) => [n.id, new Set()]));
  const edges = [];
  for (const e of (graph && graph.edges) || []) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    edges.push(e);
    adj.get(e.from).add(e.to);
    adj.get(e.to).add(e.from);
    if (edgeType(e) === 'requires') {
      reqOut.get(e.from).push(e.to);
      reqIn.get(e.to).push(e.from);
    }
  }
  const sections = [...((graph && graph.sections) || [])].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const sectionOrder = new Map(sections.map((s, i) => [s.id, i]));
  return { nodes, byId, reqIn, reqOut, adj, edges, sections, sectionOrder };
}

/**
 * Уровень узла - длина самого длинного requires-пути до него (корни - 0).
 * Циклы не вешают обход: ребро назад в стек игнорируется.
 * ids - подмножество узлов (рёбра наружу не учитываются).
 */
export function levels(idx, ids) {
  const set = ids ? new Set(ids) : new Set(idx.byId.keys());
  const lvl = new Map();
  const state = new Map(); // 1 - в стеке, 2 - готово
  const visit = (start) => {
    // итеративный DFS, чтобы глубокие цепочки не упирались в стек вызовов
    const stack = [[start, 0]];
    state.set(start, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [id, i] = top;
      const pre = idx.reqIn.get(id).filter((p) => set.has(p));
      if (i < pre.length) {
        top[1] += 1;
        const p = pre[i];
        if (!state.has(p)) {
          state.set(p, 1);
          stack.push([p, 0]);
        }
        continue;
      }
      let v = 0;
      for (const p of pre) if (state.get(p) === 2) v = Math.max(v, lvl.get(p) + 1);
      lvl.set(id, v);
      state.set(id, 2);
      stack.pop();
    }
  };
  for (const id of set) if (!state.has(id)) visit(id);
  return lvl;
}

/**
 * Раскладка: секции - горизонтальные полосы, x - уровень requires (стрелки идут слева направо),
 * внутри ячейки (секция, уровень) узлы стопкой, порядок - барицентр пререквизитов.
 */
export function layout(idx, opts = {}) {
  const o = { nodeW: 176, nodeH: 34, gapX: 56, gapY: 10, bandPadY: 14, bandGap: 10, bandHead: 22, padL: 28, padT: 10, ...opts };
  const ids = opts.ids ? [...opts.ids].filter((id) => idx.byId.has(id)) : [...idx.byId.keys()];
  const idSet = new Set(ids);
  const lvl = levels(idx, ids);
  const known = new Set(idx.sections.map((s) => s.id));
  const secOf = (n) => (known.has(n.section) ? n.section : '_other');
  const secList = [...idx.sections];
  if (ids.some((id) => !known.has(idx.byId.get(id).section))) secList.push({ id: '_other', title: 'Без секции' });

  const maxLvl = ids.reduce((m, id) => Math.max(m, lvl.get(id)), 0);
  // ячейки
  const cells = new Map();
  for (const id of ids) {
    const key = `${secOf(idx.byId.get(id))}|${lvl.get(id)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(id);
  }
  // стартовый порядок: виток, затем порядок в файле
  const fileOrder = new Map(idx.nodes.map((n, i) => [n.id, i]));
  for (const list of cells.values()) list.sort((a, b) => (idx.byId.get(a).turn ?? 9) - (idx.byId.get(b).turn ?? 9) || fileOrder.get(a) - fileOrder.get(b));

  const pos = new Map();
  const bands = [];
  const place = () => {
    pos.clear();
    bands.length = 0;
    let y = o.padT;
    for (const s of secList) {
      let rows = 0;
      for (let l = 0; l <= maxLvl; l++) rows = Math.max(rows, (cells.get(`${s.id}|${l}`) || []).length);
      if (!rows) continue;
      const h = o.bandHead + o.bandPadY * 2 + rows * o.nodeH + (rows - 1) * o.gapY;
      for (let l = 0; l <= maxLvl; l++) {
        (cells.get(`${s.id}|${l}`) || []).forEach((id, r) => {
          pos.set(id, { x: o.padL + l * (o.nodeW + o.gapX), y: y + o.bandHead + o.bandPadY + r * (o.nodeH + o.gapY), level: l, section: s.id });
        });
      }
      bands.push({ id: s.id, title: s.title || s.id, y, h, count: ids.filter((id) => secOf(idx.byId.get(id)) === s.id).length });
      y += h + o.bandGap;
    }
    return y;
  };
  place();
  // 2 прохода барицентра: по пререквизитам, затем по зависимым
  for (const dir of ['in', 'out']) {
    const nb = dir === 'in' ? idx.reqIn : idx.reqOut;
    for (const list of cells.values()) {
      const bc = new Map(list.map((id) => {
        const ys = nb.get(id).filter((p) => idSet.has(p) && pos.get(p).section === pos.get(id).section).map((p) => pos.get(p).y);
        return [id, ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : pos.get(id).y];
      }));
      list.sort((a, b) => bc.get(a) - bc.get(b));
    }
    place();
  }
  const height = bands.length ? bands[bands.length - 1].y + bands[bands.length - 1].h + o.padT : o.padT * 2;
  const width = o.padL + (maxLvl + 1) * (o.nodeW + o.gapX);
  return { pos, bands, width, height, levels: lvl, maxLevel: maxLvl, opts: o };
}

/** Все пререквизиты узла (транзитивно по requires). */
export function ancestors(idx, id) {
  const out = new Set();
  const stack = [...(idx.reqIn.get(id) || [])];
  while (stack.length) {
    const p = stack.pop();
    if (out.has(p) || p === id) continue;
    out.add(p);
    stack.push(...idx.reqIn.get(p));
  }
  return out;
}

export function descendants(idx, id) {
  const out = new Set();
  const stack = [...(idx.reqOut.get(id) || [])];
  while (stack.length) {
    const p = stack.pop();
    if (out.has(p) || p === id) continue;
    out.add(p);
    stack.push(...idx.reqOut.get(p));
  }
  return out;
}

/**
 * Путь к цели: все пререквизиты цели в порядке изучения (по уровню, затем секции), цель последней.
 * statusOf(id) -> статус; done - освоен. todo - сколько осталось.
 */
export function prereqPath(idx, targetId, statusOf = () => null) {
  if (!idx.byId.has(targetId)) return { steps: [], todo: 0, total: 0 };
  const anc = ancestors(idx, targetId);
  const ids = [...anc, targetId];
  const lvl = levels(idx, ids);
  const so = (id) => idx.sectionOrder.get(idx.byId.get(id).section) ?? 99;
  ids.sort((a, b) => lvl.get(a) - lvl.get(b) || so(a) - so(b) || a.localeCompare(b));
  const steps = ids.map((id) => {
    const st = statusOf(id);
    return { id, title: idx.byId.get(id).title, level: lvl.get(id), status: st, done: st === 'mastered', target: id === targetId };
  });
  const todo = steps.filter((s) => !s.done).length;
  const next = steps.find((s) => !s.done && s.status !== 'locked') || null;
  return { steps, todo, total: steps.length, next: next ? next.id : null };
}

/** Ego-вид: узел и соседи на расстоянии до depth по любым рёбрам. */
export function ego(idx, id, depth = 1) {
  const out = new Set([id]);
  let frontier = [id];
  for (let d = 0; d < depth; d++) {
    const nextF = [];
    for (const x of frontier) for (const y of idx.adj.get(x) || []) if (!out.has(y)) {
      out.add(y);
      nextF.push(y);
    }
    frontier = nextF;
  }
  return out;
}

/**
 * Фильтр: {turn: число|null, sections: Set|null, today: bool, statuses: Set|null, q: строка}.
 * ctx: {today: Set id узлов дня}.
 */
export function matches(node, f = {}, ctx = {}) {
  if (f.turn != null && Number(node.turn) !== Number(f.turn)) return false;
  if (f.sections && f.sections.size && !f.sections.has(node.section)) return false;
  if (f.today && !(ctx.today && ctx.today.has(node.id))) return false;
  if (f.statuses && f.statuses.size && !f.statuses.has(node.status)) return false;
  if (f.q) {
    const q = f.q.trim().toLowerCase();
    if (q && !`${node.title} ${node.id} ${node.summary || ''}`.toLowerCase().includes(q)) return false;
  }
  return true;
}

/** Обрезать подпись под ширину: примерно 6.6 px на символ при 12 px шрифте. */
export function fitLabel(text, px, charPx = 6.6) {
  const max = Math.max(4, Math.floor(px / charPx));
  const s = String(text || '');
  return s.length <= max ? s : s.slice(0, max - 1).trimEnd() + '…';
}
