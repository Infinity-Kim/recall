// Редактор схем: палитра, холст с drag и рёбрами, проверка правил, подсказки, симуляция нагрузки,
// сдача попытки, разбор с референсом рядом, экспорт JSON для агента.
import { h, clear, pct, md } from '/lib/ui.js';
import { s, marker, panZoom, rectEdgePoint, download, fill } from './svg.js';
import { fmtNum, short, ms } from './lib.js';
import { utilText, badgePlacement } from './view.mjs';

const NW = 156;
const NH = 54;
const LOADS = [0.5, 1, 2, 3, 5];

/** Раскладка схемы без координат (референс): слои по BFS от клиентов. */
export function autoLayout(schema) {
  const nodes = (schema.nodes || []).map((n) => ({ ...n }));
  const out = new Map(nodes.map((n) => [n.id, []]));
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of schema.edges || []) {
    if (!out.has(e.from) || !out.has(e.to)) continue;
    out.get(e.from).push(e.to);
    indeg.set(e.to, indeg.get(e.to) + 1);
  }
  const depth = new Map();
  let q = nodes.filter((n) => n.type === 'client' || !indeg.get(n.id)).map((n) => n.id);
  for (const id of q) depth.set(id, 0);
  while (q.length) {
    const nq = [];
    for (const id of q) for (const t of out.get(id)) if (!depth.has(t)) {
      depth.set(t, depth.get(id) + 1);
      nq.push(t);
    }
    q = nq;
  }
  const rows = new Map();
  for (const n of nodes) {
    const d = depth.has(n.id) ? depth.get(n.id) : 0;
    const r = rows.get(d) || 0;
    rows.set(d, r + 1);
    n.x = 30 + d * (NW + 60);
    n.y = 30 + r * (NH + 34);
  }
  return { nodes, edges: (schema.edges || []).map((e) => ({ ...e })) };
}

function clone(x) {
  return JSON.parse(JSON.stringify(x));
}

export function mountSchemaEditor(el, trainer, ctx) {
  const { api, V, catalog } = ctx;
  const comps = new Map(catalog.components.map((c) => [c.id, c]));
  const paletteIds = (trainer.palette && trainer.palette.length ? trainer.palette : catalog.components.map((c) => c.id)).filter((id) => comps.has(id));
  const DRAFT = `recall.schema.${trainer.id}`;

  const st = {
    schema: loadDraft() || { nodes: [], edges: [] },
    sel: null, // {kind: 'node'|'edge', id}
    result: null,
    sim: null,
    simOn: false,
    load: 1,
    hints: new Set(),
    checks: 0,
    focus: null, // подсветка нарушения {nodes, edges}
    submitted: null,
  };

  function loadDraft() {
    try {
      const raw = localStorage.getItem(DRAFT);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  function saveDraft() {
    try {
      localStorage.setItem(DRAFT, JSON.stringify(st.schema));
    } catch {}
  }

  // ── каркас ──
  const palette = h('div', { class: 'se-palette panel' });
  const svg = s('svg', { class: 'se-svg', role: 'application', 'aria-label': 'Холст схемы', tabindex: 0 });
  const vp = s('g');
  const gridRect = s('rect', { class: 'se-grid', x: -5000, y: -5000, width: 10000, height: 10000, fill: 'url(#se-dots)' });
  const edgesG = s('g');
  const nodesG = s('g');
  const ghost = s('path', { class: 'se-ghost', d: '' });
  vp.append(gridRect, edgesG, ghost, nodesG);
  svg.append(s('defs', null,
    s('pattern', { id: 'se-dots', width: 20, height: 20, patternUnits: 'userSpaceOnUse' }, s('circle', { cx: 1, cy: 1, r: 1, class: 'se-dot' })),
    marker('se-arr', 'se-arr', 9), marker('se-arr-hi', 'se-arr-hi', 9), marker('se-arr-bad', 'se-arr-bad', 9)), vp);
  const emptyHint = h('div', { class: 'se-empty' }, h('strong', null, 'Перетащи компоненты из палитры'), h('span', null, 'Связь - тяни от точки справа у узла к другому узлу'));
  const simBadge = h('div', { class: 'se-simbadge', hidden: true });
  const canvas = h('div', { class: 'se-canvas' }, svg, emptyHint, simBadge);
  const side = h('div', { class: 'se-side' });
  const btnCheck = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => check() }, 'Проверить');
  const btnSim = h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false', onclick: () => toggleSim() }, 'Нагрузка');
  const loadSel = h('select', { class: 'se-load', title: 'Множитель нагрузки от требований', onchange: () => { st.load = Number(loadSel.value); runSim(); placeSimBadge(true); } },
    ...LOADS.map((x) => h('option', { value: x, selected: x === 1 }, `x${String(x).replace('.', ',')}`)));
  const btnSubmit = h('button', { class: 'btn', type: 'button', onclick: () => submit() }, 'Сдать');
  const toolbar = h('div', { class: 'se-toolbar' },
    btnCheck, btnSim, loadSel, btnSubmit,
    h('span', { class: 'grow' }),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Скачать схему и результат JSON для разбора агентом', onclick: () => exportJson() }, 'Экспорт JSON'),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => fit() }, 'Вписать'),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => resetAll() }, 'Начать заново'));
  const debrief = h('div', { class: 'se-debrief' });
  el.append(
    h('div', { class: 'se' }, palette, h('div', { class: 'se-main' }, toolbar, canvas), side),
    debrief);

  const pz = panZoom(svg, vp, { min: 0.3, max: 2, isBackground: (t) => t === gridRect || t === svg, onChange: () => placeSimBadge() });

  // ── палитра ──
  palette.append(h('h3', { class: 'se-h' }, 'Компоненты'),
    h('p', { class: 'faint small' }, 'Тяни на холст или кликни'),
    ...paletteIds.map((id) => {
      const c = comps.get(id);
      const item = h('button', { class: 'se-pal', type: 'button', draggable: 'true', title: c.about, 'data-type': id, onclick: () => addNode(id) },
        h('span', { class: 'se-ico' }, c.icon || '▫'), h('span', { class: 'grow' }, c.title),
        c.rps ? h('span', { class: 'faint small num' }, short(c.rps)) : null);
      item.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/x-recall-comp', id);
        e.dataTransfer.effectAllowed = 'copy';
      });
      return item;
    }),
    h('p', { class: 'faint small se-pal-note' }, 'Число справа - RPS одного экземпляра'));
  svg.addEventListener('dragover', (e) => {
    if ([...e.dataTransfer.types].includes('text/x-recall-comp')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  svg.addEventListener('drop', (e) => {
    const type = e.dataTransfer.getData('text/x-recall-comp');
    if (!type) return;
    e.preventDefault();
    const p = pz.toWorld(e.clientX, e.clientY);
    addNode(type, p.x - NW / 2, p.y - NH / 2);
  });

  // ── модель ──
  function nodeById(id) {
    return st.schema.nodes.find((n) => n.id === id);
  }
  function newId(type) {
    let i = 1;
    while (nodeById(`${type}${i}`)) i++;
    return `${type}${i}`;
  }
  function addNode(type, x, y) {
    if (x == null) {
      const r = svg.getBoundingClientRect();
      const c = pz.toWorld(r.left + r.width / 2, r.top + r.height / 2);
      const k = st.schema.nodes.length % 5;
      x = c.x - NW / 2 + k * 18;
      y = c.y - NH / 2 + k * 18;
    }
    // Узел целиком в видимой части холста: брошенный у края не уезжает за рамку.
    const r = svg.getBoundingClientRect();
    if (r.width) {
      const a = pz.toWorld(r.left + 8, r.top + 8);
      const b = pz.toWorld(r.right - 8, r.bottom - 8);
      x = Math.max(a.x, Math.min(x, b.x - NW));
      y = Math.max(a.y, Math.min(y, b.y - NH - 20));
    }
    const n = { id: newId(type), type, instances: 1, x: Math.round(x / 10) * 10, y: Math.round(y / 10) * 10 };
    st.schema.nodes.push(n);
    st.sel = { kind: 'node', id: n.id };
    changed();
  }
  function addEdge(from, to) {
    if (from === to) return;
    if (st.schema.edges.some((e) => e.from === from && e.to === to)) {
      st.sel = { kind: 'edge', id: `${from}>${to}` };
      return changed(false);
    }
    const c = comps.get(nodeById(to).type);
    st.schema.edges.push({ from, to, protocol: (c && c.default_protocol) || 'http' });
    st.sel = { kind: 'edge', id: `${from}>${to}` };
    changed();
  }
  function removeSel() {
    if (!st.sel) return;
    if (st.sel.kind === 'node') {
      st.schema.nodes = st.schema.nodes.filter((n) => n.id !== st.sel.id);
      st.schema.edges = st.schema.edges.filter((e) => e.from !== st.sel.id && e.to !== st.sel.id);
    } else {
      st.schema.edges = st.schema.edges.filter((e) => `${e.from}>${e.to}` !== st.sel.id);
    }
    st.sel = null;
    changed();
  }
  function changed(dirty = true) {
    if (dirty) {
      saveDraft();
      st.result = null;
      st.focus = null;
    }
    if (st.simOn) runSim(false);
    render();
    renderSide();
  }

  // ── отрисовка холста ──
  function utilClass(u) {
    return u >= 1 ? 'bad' : u >= 0.7 ? 'warn' : 'ok';
  }
  function render() {
    emptyHint.hidden = st.schema.nodes.length > 0;
    clear(edgesG);
    clear(nodesG);
    const sim = st.simOn ? st.sim : null;
    const focusN = new Set((st.focus && st.focus.nodes) || []);
    const focusE = new Set((st.focus && st.focus.edges) || []);
    const p99path = sim && sim.p99_read_path ? sim.p99_read_path : [];
    const p99edges = new Set(p99path.slice(1).map((id, i) => `${p99path[i]}>${id}`));
    const maxRps = sim ? Math.max(1, ...Object.values(sim.edges || {}).map((x) => x.rps)) : 1;

    for (const e of st.schema.edges) {
      const a = nodeById(e.from);
      const b = nodeById(e.to);
      if (!a || !b) continue;
      const key = `${e.from}>${e.to}`;
      const ac = { x: a.x + NW / 2, y: a.y + NH / 2 };
      const bc = { x: b.x + NW / 2, y: b.y + NH / 2 };
      const p1 = rectEdgePoint(ac.x, ac.y, NW + 4, NH + 4, bc.x, bc.y);
      const p2 = rectEdgePoint(bc.x, bc.y, NW + 8, NH + 8, ac.x, ac.y);
      const load = sim && sim.edges ? sim.edges[key] : null;
      const w = load && load.rps > 0 ? 1.4 + 4 * Math.sqrt(load.rps / maxRps) : 1.6;
      const sel = st.sel && st.sel.kind === 'edge' && st.sel.id === key;
      const bad = focusE.has(key);
      const onPath = p99edges.has(key);
      const cls = `se-edge ${sel ? 'sel' : ''} ${bad ? 'bad' : ''} ${onPath ? 'p99' : ''} ${sim && load && !load.rps ? 'idle' : ''}`;
      const line = s('line', { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, class: cls, 'stroke-width': w.toFixed(1), 'marker-end': `url(#${bad ? 'se-arr-bad' : sel || onPath ? 'se-arr-hi' : 'se-arr'})` });
      const hit = s('line', { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, class: 'se-edge-hit', 'data-edge': key });
      hit.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      hit.addEventListener('click', (ev) => {
        ev.stopPropagation();
        st.sel = { kind: 'edge', id: key };
        render();
        renderSide();
      });
      const mx = (p1.x + p2.x) / 2;
      const my = (p1.y + p2.y) / 2;
      const text = load ? `${e.protocol} · ${short(load.rps)}` : e.protocol;
      const tw = text.length * 6.2 + 10;
      const label = s('g', { class: `se-elabel ${sel ? 'sel' : ''} ${bad ? 'bad' : ''}`, transform: `translate(${mx},${my})` },
        s('rect', { x: -tw / 2, y: -9, width: tw, height: 17, rx: 8.5 }), s('text', { y: 3.5, 'text-anchor': 'middle', text }));
      label.addEventListener('click', (ev) => {
        ev.stopPropagation();
        st.sel = { kind: 'edge', id: key };
        render();
        renderSide();
      });
      edgesG.append(line, hit, label);
    }

    for (const n of st.schema.nodes) {
      const c = comps.get(n.type) || { title: n.type, icon: '?' };
      const ns = sim && sim.nodes ? sim.nodes[n.id] : null;
      const sel = st.sel && st.sel.kind === 'node' && st.sel.id === n.id;
      const bottleneck = sim && sim.bottleneck === n.id && ns && ns.util > 0;
      const cls = ['se-node', sel ? 'sel' : '', focusN.has(n.id) ? 'bad' : '', ns ? `u-${utilClass(ns.util)}` : '', bottleneck ? 'neck' : '', p99path.includes(n.id) ? 'p99' : ''].join(' ');
      const g = s('g', { class: cls, transform: `translate(${n.x},${n.y})`, 'data-node': n.id, tabindex: 0 });
      fill(g, 
        s('rect', { class: 'se-box', width: NW, height: NH, rx: 8 }),
        s('text', { class: 'se-icon', x: 12, y: 31, text: c.icon || '' }),
        s('text', { class: 'se-title', x: 38, y: 22, text: fitText(n.label || c.title, 15) }),
        s('text', { class: 'se-sub', x: 38, y: 39, text: ns ? `${short(ns.rps)} rps · ${utilText(ns.util)}` : `${n.instances > 1 ? `×${n.instances}` : '×1'} · ${c.rps ? `${short(c.rps * n.instances)} rps` : 'источник'}` }),
        n.instances > 1 ? s('g', { class: 'se-inst', transform: `translate(${NW - 14},-7)` }, s('rect', { x: -14, y: 0, width: 28, height: 16, rx: 8 }), s('text', { y: 12, 'text-anchor': 'middle', text: `×${n.instances}` })) : null,
        ns && ns.capacity !== null && Number.isFinite(ns.capacity) ? s('rect', { class: `se-ubar ${utilClass(ns.util)}`, x: 0, y: NH - 4, width: Math.max(2, Math.min(1, ns.util) * NW), height: 4, rx: 2 }) : null,
        bottleneck ? s('g', { class: `se-neck ${utilClass(ns.util)}`, transform: `translate(${NW / 2},${NH + 14})` }, s('rect', { x: -48, y: -10, width: 96, height: 18, rx: 9 }), s('text', { y: 3.5, 'text-anchor': 'middle', text: 'узкое место' })) : null,
        s('circle', { class: 'se-port', cx: NW, cy: NH / 2, r: 6, 'data-port': n.id }));
      bindNode(g, n);
      nodesG.append(g);
    }
    renderSimBadge();
  }

  function fitText(t, max) {
    const str = String(t);
    return str.length > max ? str.slice(0, max - 1) + '…' : str;
  }

  // перетаскивание узла и протягивание ребра
  function bindNode(g, n) {
    g.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const port = e.target.closest('.se-port');
      const start = pz.toWorld(e.clientX, e.clientY);
      g.setPointerCapture(e.pointerId);
      if (port) {
        const move = (ev) => {
          const p = pz.toWorld(ev.clientX, ev.clientY);
          ghost.setAttribute('d', `M${n.x + NW},${n.y + NH / 2} L${p.x},${p.y}`);
          const over = targetNodeAt(ev.clientX, ev.clientY);
          nodesG.querySelectorAll('.se-node.drop').forEach((x) => x.classList.remove('drop'));
          if (over && over !== n.id) nodesG.querySelector(`[data-node="${CSS.escape(over)}"]`)?.classList.add('drop');
        };
        const up = (ev) => {
          g.removeEventListener('pointermove', move);
          g.removeEventListener('pointerup', up);
          ghost.setAttribute('d', '');
          const over = targetNodeAt(ev.clientX, ev.clientY);
          if (over && over !== n.id) addEdge(n.id, over);
          else render();
        };
        g.addEventListener('pointermove', move);
        g.addEventListener('pointerup', up);
        return;
      }
      const ox = n.x;
      const oy = n.y;
      let moved = false;
      const move = (ev) => {
        const p = pz.toWorld(ev.clientX, ev.clientY);
        if (!moved && Math.hypot(p.x - start.x, p.y - start.y) < 3) return;
        moved = true;
        n.x = Math.round((ox + p.x - start.x) / 10) * 10;
        n.y = Math.round((oy + p.y - start.y) / 10) * 10;
        g.setAttribute('transform', `translate(${n.x},${n.y})`);
        renderEdgesOnly();
      };
      const up = () => {
        g.removeEventListener('pointermove', move);
        g.removeEventListener('pointerup', up);
        st.sel = { kind: 'node', id: n.id };
        if (moved) saveDraft();
        render();
        renderSide();
      };
      g.addEventListener('pointermove', move);
      g.addEventListener('pointerup', up);
    });
    g.addEventListener('click', (e) => e.stopPropagation());
  }
  function renderEdgesOnly() {
    // дешёвый перерасчёт при drag: перерисовать всё, но без панели
    const keep = st.sel;
    render();
    st.sel = keep;
  }
  function targetNodeAt(cx, cy) {
    const p = pz.toWorld(cx, cy);
    const hit = st.schema.nodes.find((m) => p.x >= m.x - 6 && p.x <= m.x + NW + 6 && p.y >= m.y - 6 && p.y <= m.y + NH + 6);
    return hit ? hit.id : null;
  }

  svg.addEventListener('click', () => {
    if (st.sel) {
      st.sel = null;
      render();
      renderSide();
    }
  });
  svg.addEventListener('keydown', (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && st.sel) {
      e.preventDefault();
      removeSel();
    }
  });

  function fit() {
    if (!st.schema.nodes.length) return pz.set({ x: 40, y: 40, k: 1 });
    const xs = st.schema.nodes.map((n) => n.x);
    const ys = st.schema.nodes.map((n) => n.y);
    const x0 = Math.min(...xs) - 30;
    const y0 = Math.min(...ys) - 30;
    pz.fit({ x: x0, y: y0, w: Math.max(...xs) + NW + 30 - x0, h: Math.max(...ys) + NH + 50 - y0 }, { kMin: 0.4, kMax: 1 });
  }

  // ── проверка и симуляция ──
  function scaledTrainer() {
    const r = trainer.requirements || {};
    return { ...trainer, requirements: { ...r, rps_read: (r.rps_read || 0) * st.load, rps_write: (r.rps_write || 0) * st.load } };
  }
  function runSim(draw = true) {
    st.sim = V.simulate(st.schema, scaledTrainer().requirements, catalog);
    if (draw) {
      render();
      renderSide();
    }
  }
  function toggleSim() {
    st.simOn = !st.simOn;
    btnSim.setAttribute('aria-pressed', String(st.simOn));
    if (st.simOn) {
      runSim();
      placeSimBadge(true);
    } else {
      render();
      renderSide();
    }
  }
  function check() {
    st.checks += 1;
    st.result = V.validate(trainer, st.schema, catalog, { reveal: false });
    st.focus = null;
    if (st.simOn) runSim(false);
    render();
    renderSide();
    api.post('/api/events', { kind: 'trainer_check', payload: { trainer_id: trainer.id, score: st.result.score, violations: st.result.violations.map((v) => v.rule_id) } }).catch(() => {});
  }

  function renderSimBadge() {
    const sim = st.simOn ? st.sim : null;
    simBadge.hidden = !sim;
    if (!sim) return;
    const req = trainer.requirements || {};
    const p99ok = req.p99_ms == null || (sim.p99_read_ms != null && sim.p99_read_ms <= req.p99_ms);
    const neck = sim.bottleneck ? sim.nodes[sim.bottleneck] : null;
    fill(simBadge, 
      h('span', null, `Нагрузка x${String(st.load).replace('.', ',')}: ${short(sim.requirements.rps_read)} чт. + ${short(sim.requirements.rps_write)} зап./с`),
      h('span', { class: p99ok ? 'ok' : 'bad' }, `p99 чтения ${ms(sim.p99_read_ms)}${req.p99_ms ? ` / цель ${ms(req.p99_ms)}` : ''}`),
      neck ? h('span', { class: neck.util >= 1 ? 'bad' : '' }, `узкое место: ${neck.label} ${utilText(neck.util)}`) : null);
    placeSimBadge();
  }

  // Плашка нагрузки не должна закрывать узлы: сверху, если там свободно, иначе снизу;
  // если заняты оба края - при включении нагрузки вид сдвигается вниз под плашку.
  function placeSimBadge(panIfNeeded = false) {
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (!cw || !ch || simBadge.hidden) return;
    const t = pz.get();
    const nodes = st.schema.nodes.map((n) => ({ x: n.x * t.k + t.x, y: (n.y - 8) * t.k + t.y, w: NW * t.k, h: (NH + 32) * t.k }));
    const place = badgePlacement({ badge: { w: simBadge.offsetWidth, h: simBadge.offsetHeight }, canvas: { w: cw, h: ch }, nodes });
    simBadge.classList.toggle('bottom', place.pos === 'bottom');
    if (panIfNeeded && place.dy > 0) pz.set({ y: t.y + place.dy });
  }

  // ── правая панель ──
  function renderSide() {
    fill(side, 
      briefBlock(),
      st.sel ? inspector() : null,
      st.result ? resultBlock() : h('p', { class: 'faint small se-pad' }, 'Собери схему и нажми «Проверить»: правила задачи покажут, что не так.'),
      st.simOn && st.sim ? simBlock() : null);
  }

  let briefOpen = true;
  function briefBlock() {
    const r = trainer.requirements || {};
    const rows = [
      ['Чтения', r.rps_read != null ? `${fmtNum(r.rps_read)} rps` : null],
      ['Записи', r.rps_write != null ? `${fmtNum(r.rps_write)} rps` : null],
      ['Данные', r.data_gb != null ? `${fmtNum(r.data_gb)} ГБ` : null],
      ['p99', r.p99_ms != null ? `${fmtNum(r.p99_ms)} мс` : null],
      ['Доступность', r.availability ? `${r.availability} %` : null],
    ].filter((x) => x[1]);
    const det = h('details', { class: 'panel se-brief', open: briefOpen, ontoggle: (e) => { briefOpen = e.target.open; } },
      h('summary', null, 'Задача'),
      h('p', null, trainer.brief || ''),
      rows.length ? h('dl', { class: 'kv small' }, ...rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', { class: 'num' }, v)])) : null);
    return det;
  }

  function inspector() {
    if (st.sel.kind === 'node') {
      const n = nodeById(st.sel.id);
      if (!n) return null;
      const c = comps.get(n.type) || {};
      const inst = h('input', { type: 'number', min: 1, max: 64, value: n.instances || 1, class: 'se-num', 'aria-label': 'Экземпляры',
        onchange: () => { n.instances = Math.max(1, Math.min(64, Math.floor(Number(inst.value) || 1))); changed(); } });
      const step = (d) => { n.instances = Math.max(1, Math.min(64, (n.instances || 1) + d)); changed(); };
      const label = h('input', { type: 'text', value: n.label || '', placeholder: c.title, onchange: () => { n.label = label.value.trim() || undefined; changed(); } });
      const props = [];
      if (c.hit_ratio != null) {
        const v = n.props && n.props.hit_ratio != null ? n.props.hit_ratio : c.hit_ratio;
        const out = h('span', { class: 'num small' }, pct(v));
        const range = h('input', { type: 'range', min: 0, max: 0.99, step: 0.01, value: v,
          oninput: () => { out.textContent = pct(Number(range.value)); },
          onchange: () => { n.props = { ...(n.props || {}), hit_ratio: Number(range.value) }; changed(); } });
        props.push(h('label', { class: 'field' }, 'Hit-ratio', h('div', { class: 'row' }, range, out)));
      }
      if (c.rps) {
        const rps = h('input', { type: 'number', min: 1, value: (n.props && n.props.rps) || '', placeholder: String(c.rps),
          onchange: () => { const v = Number(rps.value); n.props = { ...(n.props || {}) }; if (v > 0) n.props.rps = v; else delete n.props.rps; changed(); } });
        props.push(h('label', { class: 'field' }, 'RPS на экземпляр', rps));
      }
      const outE = st.schema.edges.filter((e) => e.from === n.id).length;
      const inE = st.schema.edges.filter((e) => e.to === n.id).length;
      return h('div', { class: 'panel se-insp' },
        h('div', { class: 'spread' }, h('h3', null, `${c.icon || ''} ${c.title || n.type}`), h('span', { class: 'faint small mono' }, n.id)),
        c.about ? h('p', { class: 'faint small' }, c.about) : null,
        h('label', { class: 'field' }, 'Подпись', label),
        c.rps !== null && c.role !== 'source' ? h('label', { class: 'field' }, 'Экземпляры',
          h('div', { class: 'row' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => step(-1), 'aria-label': 'Меньше' }, '−'), inst, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => step(1), 'aria-label': 'Больше' }, '+'),
            c.rps ? h('span', { class: 'faint small' }, `ёмкость ${short(((n.props && n.props.rps) || c.rps) * (n.instances || 1))} rps`) : null)) : null,
        ...props,
        h('div', { class: 'spread' }, h('span', { class: 'faint small' }, `связи: входящих ${inE}, исходящих ${outE}`),
          h('button', { class: 'btn btn-sm se-del', type: 'button', onclick: removeSel }, 'Удалить')));
    }
    const e = st.schema.edges.find((x) => `${x.from}>${x.to}` === st.sel.id);
    if (!e) return null;
    const a = nodeById(e.from);
    const b = nodeById(e.to);
    const proto = h('select', { onchange: () => { e.protocol = proto.value; changed(); } }, ...catalog.protocols.map((p) => h('option', { value: p, selected: p === e.protocol }, p)));
    return h('div', { class: 'panel se-insp' },
      h('h3', null, 'Связь'),
      h('p', { class: 'small' }, `${a.label || comps.get(a.type).title} → ${b.label || comps.get(b.type).title}`),
      h('label', { class: 'field' }, 'Протокол', proto),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => {
          if (st.schema.edges.some((x) => x.from === e.to && x.to === e.from)) return;
          [e.from, e.to] = [e.to, e.from];
          st.sel = { kind: 'edge', id: `${e.from}>${e.to}` };
          changed();
        } }, 'Развернуть'),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn btn-sm se-del', type: 'button', onclick: removeSel }, 'Удалить')));
  }

  function resultBlock() {
    const r = st.result;
    const total = r.passed.length + r.violations.length;
    const errs = r.structure.filter((x) => x.level === 'error');
    const warns = r.structure.filter((x) => x.level !== 'error');
    return h('div', { class: 'panel se-result' },
      h('div', { class: 'spread' }, h('h3', null, 'Проверка'),
        h('span', { class: `badge num ${r.ok ? 'good' : r.score >= 50 ? 'warn' : 'bad'}` }, `${r.score} %`)),
      h('p', { class: 'small muted' }, r.ok ? 'Все правила выполнены. Посмотри нагрузку и сдавай.' : `Выполнено правил: ${r.passed.length} из ${total}`),
      ...errs.map((x) => h('div', { class: 'se-viol err' }, h('span', null, x.message))),
      ...r.violations.map((v) => {
        const hintShown = st.hints.has(v.rule_id);
        const rule = (trainer.rules || []).find((x) => x.id === v.rule_id);
        const item = h('div', { class: `se-viol ${st.focus && st.focus.id === v.rule_id ? 'on' : ''}`, tabindex: 0 },
          h('div', { class: 'se-viol-msg' }, v.message),
          v.details && v.details.length && v.details[0] !== v.message ? h('ul', { class: 'small muted' }, ...v.details.slice(0, 3).map((d) => h('li', null, d))) : null,
          hintShown && rule && rule.hint ? h('div', { class: 'se-hint' }, rule.hint) : null,
          !hintShown && rule && rule.hint ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: (ev) => {
            ev.stopPropagation();
            st.hints.add(v.rule_id);
            renderSide();
          } }, 'Подсказка') : null);
        item.addEventListener('click', () => {
          st.focus = st.focus && st.focus.id === v.rule_id ? null : { id: v.rule_id, nodes: v.nodes, edges: v.edges };
          render();
          renderSide();
        });
        return item;
      }),
      ...(r.deferred || []).map((d) => h('div', { class: 'se-hint small' },
        `С витка ${d.from_turn} проверяется: ${d.message}. ${d.would_pass ? 'Сейчас укладываешься.' : `Сейчас нет${d.details && d.details.length ? `: ${d.details[0]}` : ''}.`} На этом витке в счёт не идёт.`)),
      warns.length ? h('details', { class: 'small' }, h('summary', { class: 'muted' }, `Замечания: ${warns.length}`), h('ul', { class: 'muted' }, ...warns.map((x) => h('li', null, x.message)))) : null,
      st.hints.size ? h('p', { class: 'faint small' }, `Подсказок открыто: ${st.hints.size}`) : null);
  }

  function simBlock() {
    const sim = st.sim;
    const req = trainer.requirements || {};
    const rows = Object.values(sim.nodes).filter((n) => Number.isFinite(n.capacity) && n.rps > 0).sort((a, b) => b.util - a.util).slice(0, 8);
    const servedR = sim.requirements.rps_read ? sim.served.read / sim.requirements.rps_read : 1;
    const servedW = sim.requirements.rps_write ? sim.served.write / sim.requirements.rps_write : 1;
    const kv = [
      ['p99 чтения', ms(sim.p99_read_ms), req.p99_ms != null && sim.p99_read_ms != null ? (sim.p99_read_ms <= req.p99_ms ? 'ok' : 'bad') : ''],
      ['p99 записи', ms(sim.p99_write_ms), ''],
      ['Обслужено чтений', pct(servedR), servedR < 0.999 ? 'bad' : 'ok'],
      ['Обслужено записей', pct(servedW), servedW < 0.999 ? 'bad' : 'ok'],
      sim.replica_lag_ms != null ? ['Lag реплик', ms(sim.replica_lag_ms), sim.replica_lag_ms > 1000 ? 'bad' : ''] : null,
    ].filter(Boolean);
    const path = (sim.p99_read_path || []).map((id) => (sim.nodes[id] ? sim.nodes[id].label : id));
    return h('div', { class: 'panel se-simp' },
      h('h3', null, `Нагрузка x${String(st.load).replace('.', ',')}`),
      h('dl', { class: 'kv small' }, ...kv.flatMap(([k, v, c]) => [h('dt', null, k), h('dd', { class: `num ${c}` }, v)])),
      path.length ? h('p', { class: 'small muted' }, 'Самая медленная цепочка чтения: ', h('span', { class: 'se-chain' }, path.join(' → '))) : null,
      rows.length ? h('div', { class: 'se-util' }, ...rows.map((n) => h('div', { class: `se-urow ${n.id === sim.bottleneck ? 'neck' : ''}` },
        h('span', { class: 'grow' }, n.label, n.instances > 1 ? h('span', { class: 'faint' }, ` ×${n.instances}`) : null),
        h('div', { class: 'meter' }, h('i', { class: utilClass(n.util), style: { width: `${Math.min(100, n.util * 100)}%` } })),
        h('span', { class: `num small ${utilClass(n.util)}` }, utilText(n.util))))) : null,
      sim.warnings.length ? h('ul', { class: 'small muted' }, ...sim.warnings.slice(0, 4).map((w) => h('li', null, w.message))) : null,
      h('p', { class: 'faint small' }, 'Подними множитель нагрузки - увидишь, что сломается первым.'));
  }

  // ── сдача, разбор, экспорт ──
  async function submit() {
    const res = V.validate(trainer, st.schema, catalog, { reveal: true });
    st.result = { ...res, violations: res.violations };
    btnSubmit.disabled = true;
    const exp = V.exportSchema(trainer, st.schema, res);
    const body = {
      trainer_id: trainer.id,
      score: res.score,
      submission: { nodes: st.schema.nodes, edges: st.schema.edges },
      violations: res.violations.map((v) => v.rule_id),
      passed: res.passed,
      hints_used: [...st.hints],
      checks: st.checks,
      sim: { bottleneck: res.sim.bottleneck, p99_read_ms: res.sim.p99_read_ms, p99_write_ms: res.sim.p99_write_ms, replica_lag_ms: res.sim.replica_lag_ms },
    };
    let saved = null;
    try {
      saved = await api.post('/api/attempts', body);
      ctx.saved && ctx.saved(saved);
    } catch (e) {
      api.toast && api.toast(`Не сохранил попытку: ${e.message}`);
    } finally {
      btnSubmit.disabled = false;
    }
    st.submitted = { res, exp, saved };
    render();
    renderSide();
    renderDebrief();
    debrief.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderDebrief() {
    const { res } = st.submitted;
    const cmp = V.compareWithReference(trainer, st.schema, catalog);
    const typeTitle = (t) => (comps.get(t) ? comps.get(t).title : t);
    const row = (label, a, b) => h('tr', null, h('th', null, label), h('td', { class: 'num' }, a), h('td', { class: 'num' }, b));
    const m = cmp.mine;
    const r = cmp.ref;
    const mini = (schema, title) => {
      const box = h('div', { class: 'se-mini' }, h('div', { class: 'se-mini-h' }, title));
      box.append(miniSvg(schema));
      return box;
    };
    fill(debrief, h('div', { class: 'panel stack' },
      h('div', { class: 'spread' }, h('h2', null, 'Разбор'), h('span', { class: `badge num ${res.score >= 80 ? 'good' : res.score >= 50 ? 'warn' : 'bad'}` }, `счёт ${res.score} %`)),
      res.deferred && res.deferred.length ? h('p', { class: 'small muted' }, ...res.deferred.map((d) => `С витка ${d.from_turn}: ${d.message}${d.would_pass ? ' - уже укладываешься' : ' - пока нет'}. `)) : null,
      res.violations.length ? h('div', null, h('h3', null, 'Что осталось'), h('ul', null, ...res.violations.map((v) => h('li', null, v.message, v.hint ? h('span', { class: 'muted' }, ` - ${v.hint}`) : null)))) : h('p', { class: 'se-good' }, 'Все правила выполнены.'),
      trainer.debrief ? h('div', null, h('h3', null, 'Разбор решения'), md(trainer.debrief)) : null,
      trainer.reference ? h('div', { class: 'se-cmp' }, mini(st.schema, 'Твоя схема'), mini(autoLayout(trainer.reference), 'Эталон')) : null,
      r ? h('table', { class: 'se-table small' },
        h('thead', null, h('tr', null, h('th'), h('th', null, 'Твоя'), h('th', null, 'Эталон'))),
        h('tbody', null,
          row('Компоненты', m.components, r.components),
          row('Экземпляры', m.instances, r.instances),
          row('Связи', m.edges, r.edges),
          row('p99 чтения', ms(m.p99_read_ms), ms(r.p99_read_ms)),
          row('p99 записи', ms(m.p99_write_ms), ms(r.p99_write_ms)),
          row('Узкое место', m.bottleneck ? `${m.bottleneck.label} ${utilText(m.bottleneck.util)}` : '-', r.bottleneck ? `${r.bottleneck.label} ${utilText(r.bottleneck.util)}` : '-'),
          row('Перегружено узлов', m.overloaded, r.overloaded))) : null,
      cmp.missing_types && cmp.missing_types.length ? h('p', { class: 'small' }, 'В эталоне есть, у тебя нет: ', cmp.missing_types.map(typeTitle).join(', ')) : null,
      cmp.extra_types && cmp.extra_types.length ? h('p', { class: 'small muted' }, 'У тебя есть, в эталоне нет: ', cmp.extra_types.map(typeTitle).join(', '), '. Это не ошибка, если ты можешь объяснить зачем.') : null,
      cmp.fewer_instances && cmp.fewer_instances.length ? h('p', { class: 'small muted' }, 'Меньше экземпляров, чем в эталоне: ', cmp.fewer_instances.map(typeTitle).join(', ')) : null,
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: () => exportJson() }, 'Экспорт JSON для разбора агентом'),
        h('span', { class: 'faint small' }, 'Отдай файл наставнику: «разбери мою схему», он увидит нарушения и нагрузку.'))));
  }

  function miniSvg(schema) {
    const nodes = schema.nodes || [];
    const xs = nodes.map((n) => n.x || 0);
    const ys = nodes.map((n) => n.y || 0);
    const x0 = Math.min(0, ...xs) - 10;
    const y0 = Math.min(0, ...ys) - 10;
    const w = Math.max(200, ...xs.map((x) => x + NW)) - x0 + 10;
    const hh = Math.max(100, ...ys.map((y) => y + NH)) - y0 + 10;
    const g = s('svg', { class: 'se-mini-svg', viewBox: `${x0} ${y0} ${w} ${hh}`, preserveAspectRatio: 'xMidYMid meet' });
    g.append(s('defs', null, marker(`mini-arr-${Math.random().toString(36).slice(2, 7)}`, 'se-arr', 9)));
    const mid = g.querySelector('marker').id;
    const by = new Map(nodes.map((n) => [n.id, n]));
    for (const e of schema.edges || []) {
      const a = by.get(e.from);
      const b = by.get(e.to);
      if (!a || !b) continue;
      const p1 = rectEdgePoint(a.x + NW / 2, a.y + NH / 2, NW + 4, NH + 4, b.x + NW / 2, b.y + NH / 2);
      const p2 = rectEdgePoint(b.x + NW / 2, b.y + NH / 2, NW + 8, NH + 8, a.x + NW / 2, a.y + NH / 2);
      g.append(s('line', { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, class: 'se-edge', 'stroke-width': 1.6, 'marker-end': `url(#${mid})` }));
    }
    for (const n of nodes) {
      const c = comps.get(n.type) || { title: n.type };
      g.append(s('g', { class: 'se-node', transform: `translate(${n.x},${n.y})` },
        s('rect', { class: 'se-box', width: NW, height: NH, rx: 8 }),
        s('text', { class: 'se-icon', x: 12, y: 31, text: c.icon || '' }),
        s('text', { class: 'se-title', x: 38, y: 24, text: fitText(n.label || c.title, 15) }),
        s('text', { class: 'se-sub', x: 38, y: 40, text: `×${n.instances || 1}` })));
    }
    return g;
  }

  function exportJson() {
    const res = st.result && st.result.sim ? st.result : V.validate(trainer, st.schema, catalog, { reveal: true });
    const data = V.exportSchema(trainer, st.schema, res);
    data.layout = Object.fromEntries(st.schema.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    data.hints_used = [...st.hints];
    data.checks = st.checks;
    data.exported_at = new Date().toISOString();
    const text = JSON.stringify(data, null, 2);
    download(`${trainer.id}-schema.json`, text);
    api.copy && api.copy(text);
  }

  function resetAll() {
    if (st.schema.nodes.length && !confirm('Очистить холст? Черновик удалится.')) return;
    st.schema = { nodes: [], edges: [] };
    st.sel = null;
    st.result = null;
    st.focus = null;
    st.hints.clear();
    st.submitted = null;
    clear(debrief);
    try {
      localStorage.removeItem(DRAFT);
    } catch {}
    changed(false);
  }

  render();
  renderSide();
  requestAnimationFrame(() => fit());

  return {
    unmount() {},
    // для тестов и агента
    get schema() {
      return clone(st.schema);
    },
  };
}
