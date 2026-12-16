// Вкладка «Граф»: граф знаний по секциям, статусы и освоение, фильтры, карточка узла, ego-вид и путь к цели.
import { h, clear, statusBadge, STATUS, pct, pl } from '/lib/ui.js';
import { s, marker, arc, hcurve, panZoom, useCss, fill } from '/modules/schema/svg.js';
import * as G from './graph-core.mjs';

useCss('/modules/graph/graph.css');

const TYPE_TITLE = { schema: 'схема', estimate: 'оценка', scenario: 'сценарий', order: 'порядок' };

function mount(el, api) {
  const st = {
    data: null,
    today: new Set(),
    idx: null,
    lay: null,
    sel: null,
    mode: 'all', // all | ego | path
    egoDepth: 1,
    target: null,
    filter: { turn: null, sections: new Set(), today: false, statuses: new Set(), q: '' },
    nodeCache: new Map(),
    pz: null,
    firstFit: true,
  };

  const root = h('div', { class: 'kg' });
  fill(el, root);

  // ── каркас ──
  const search = h('input', { type: 'search', class: 'kg-search', placeholder: 'Найти узел', 'aria-label': 'Найти узел' });
  const turnSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Виток' });
  const todayBtn = h('button', { class: 'btn btn-sm kg-today', type: 'button', 'aria-pressed': 'false' }, 'Сегодня');
  const legend = h('div', { class: 'kg-legend', role: 'group', 'aria-label': 'Статусы' });
  const modeBar = h('div', { class: 'kg-mode' });
  const zoomBar = h('div', { class: 'seg' },
    h('button', { class: 'btn btn-sm', type: 'button', title: 'Отдалить', onclick: () => st.pz.zoomBy(1 / 1.25) }, '−'),
    h('button', { class: 'btn btn-sm', type: 'button', title: 'Приблизить', onclick: () => st.pz.zoomBy(1.25) }, '+'),
    h('button', { class: 'btn btn-sm', type: 'button', title: 'Вписать граф', onclick: () => fitAll(true) }, 'Вписать'));
  const chips = h('div', { class: 'kg-chips', role: 'group', 'aria-label': 'Секции' });
  const svg = s('svg', { class: 'kg-svg', role: 'img', 'aria-label': 'Граф знаний' });
  const vp = s('g', { class: 'kg-vp' });
  const labelsG = s('g', { class: 'kg-band-labels' });
  svg.append(s('defs', null, marker('kg-arr', 'kg-arr'), marker('kg-arr-hi', 'kg-arr-hi'), marker('kg-arr-dim', 'kg-arr-dim')), vp, labelsG);
  const canvas = h('div', { class: 'kg-canvas' }, svg, h('div', { class: 'kg-hint faint small' }, 'Тяни фон - сдвиг, колесо - масштаб, двойной клик по узлу - его окрестность'));
  const side = h('aside', { class: 'kg-side panel' });
  root.append(
    h('div', { class: 'kg-bar' }, search, h('span', { class: 'faint small' }, 'Виток'), turnSeg, todayBtn, legend, h('span', { class: 'grow' }), modeBar, zoomBar),
    chips,
    h('div', { class: 'kg-body' }, canvas, side));

  st.pz = panZoom(svg, vp, {
    min: 0.12,
    max: 2.5,
    isBackground: (t) => !t.closest('.kn'),
    onChange: () => placeBandLabels(),
  });

  search.addEventListener('input', () => {
    st.filter.q = search.value;
    applyFilter();
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const hit = visibleNodes().find((n) => G.matches(n, st.filter, { today: st.today }));
      if (hit) select(hit.id, { center: true });
    }
    if (e.key === 'Escape') {
      search.value = '';
      st.filter.q = '';
      applyFilter();
    }
  });
  todayBtn.addEventListener('click', () => {
    st.filter.today = !st.filter.today;
    todayBtn.setAttribute('aria-pressed', String(st.filter.today));
    applyFilter();
    if (st.filter.today) fitMatching();
  });
  svg.addEventListener('click', (e) => {
    if (!e.target.closest('.kn')) select(null);
  });
  const onKey = (e) => {
    if (e.key === 'Escape' && !e.target.closest('input, textarea')) {
      if (st.mode !== 'all') setMode('all');
      else select(null);
    }
  };
  document.addEventListener('keydown', onKey);

  // ── данные ──
  async function load() {
    const [graph, today] = await Promise.all([api.get('/api/graph'), api.get('/api/today').catch(() => null)]);
    st.data = graph;
    st.today = new Set(((today && today.nodes_today) || []).map((n) => n.id));
    st.idx = G.buildIndex(graph);
    st.nodeCache.clear();
    if (st.sel && !st.idx.byId.has(st.sel)) st.sel = null;
    if (st.target && !st.idx.byId.has(st.target)) setMode('all', { silent: true });
    renderControls();
    render();
    renderSide();
  }

  function statusOf(id) {
    const n = st.idx.byId.get(id);
    return n ? n.status : null;
  }

  function visibleIds() {
    if (st.mode === 'ego' && st.sel) return G.ego(st.idx, st.sel, st.egoDepth);
    if (st.mode === 'path' && st.target) return new Set(G.prereqPath(st.idx, st.target, statusOf).steps.map((x) => x.id));
    return null;
  }
  function visibleNodes() {
    const ids = visibleIds();
    return ids ? [...ids].map((id) => st.idx.byId.get(id)) : st.idx.nodes;
  }

  // ── панель управления ──
  function renderControls() {
    const nodes = st.idx.nodes;
    const turns = [...new Set(nodes.map((n) => n.turn).filter((t) => t != null))].sort((a, b) => a - b);
    fill(turnSeg, 
      ...[null, ...turns].map((t) => h('button', {
        class: 'btn btn-sm', type: 'button', 'aria-pressed': String(st.filter.turn === t),
        onclick: () => { st.filter.turn = t; renderControls(); applyFilter(); },
      }, t == null ? 'Все' : String(t))));
    const counts = Object.fromEntries(G.STATUSES.map((k) => [k, nodes.filter((n) => n.status === k).length]));
    fill(legend, ...G.STATUSES.map((k) => h('button', {
      class: `kg-leg ${st.filter.statuses.has(k) ? 'on' : ''}`, type: 'button', 'aria-pressed': String(st.filter.statuses.has(k)),
      title: `Показать только: ${STATUS[k]}`,
      onclick: () => { st.filter.statuses.has(k) ? st.filter.statuses.delete(k) : st.filter.statuses.add(k); renderControls(); applyFilter(); },
    }, h('span', { class: `kg-sw sw-${k}` }), STATUS[k], h('span', { class: 'num faint' }, String(counts[k])))));
    const secCount = new Map();
    for (const n of nodes) secCount.set(n.section, (secCount.get(n.section) || 0) + 1);
    fill(chips, 
      h('button', { class: `chip ${st.filter.sections.size ? '' : 'on'}`, type: 'button', onclick: () => { st.filter.sections.clear(); renderControls(); applyFilter(); } }, 'Все секции'),
      ...st.idx.sections.filter((x) => secCount.get(x.id)).map((x) => h('button', {
        class: `chip ${st.filter.sections.has(x.id) ? 'on' : ''}`, type: 'button', 'aria-pressed': String(st.filter.sections.has(x.id)),
        onclick: (e) => {
          if (!(e.metaKey || e.ctrlKey || e.shiftKey)) st.filter.sections = new Set(st.filter.sections.has(x.id) && st.filter.sections.size === 1 ? [] : [x.id]);
          else st.filter.sections.has(x.id) ? st.filter.sections.delete(x.id) : st.filter.sections.add(x.id);
          renderControls();
          applyFilter();
          if (st.filter.sections.size && st.mode === 'all') fitMatching();
        },
      }, x.title, h('span', { class: 'num faint' }, String(secCount.get(x.id))))));
    const modeBtn = (id, label, title, enabled) => h('button', {
      class: 'btn btn-sm', type: 'button', 'aria-pressed': String(st.mode === id), disabled: !enabled, title,
      onclick: () => setMode(id),
    }, label);
    fill(modeBar, h('div', { class: 'seg' },
      modeBtn('all', 'Весь граф', 'Все узлы', true),
      modeBtn('ego', 'Окрестность', st.sel ? 'Узел и его соседи' : 'Сначала выбери узел', !!st.sel),
      modeBtn('path', 'Путь к цели', st.sel || st.target ? 'Все пререквизиты цели по порядку' : 'Сначала выбери узел', !!(st.sel || st.target))),
    st.mode === 'ego' ? h('div', { class: 'seg' }, ...[1, 2].map((d) => h('button', {
      class: 'btn btn-sm', type: 'button', 'aria-pressed': String(st.egoDepth === d), title: `Соседи до ${d} шага`,
      onclick: () => { st.egoDepth = d; renderControls(); render(); fitAll(); },
    }, `${d} шаг${d > 1 ? 'а' : ''}`))) : null);
  }

  function setMode(mode, { silent } = {}) {
    if (mode === 'path') st.target = st.sel || st.target;
    if (mode === 'all') st.target = null;
    st.mode = mode;
    if (silent) return;
    renderControls();
    render();
    fitAll();
    renderSide();
  }

  // ── отрисовка ──
  const nodeEls = new Map();
  const edgeEls = [];
  let bandRects = [];

  function render() {
    const ids = visibleIds();
    const lay = G.layout(st.idx, { ids: ids || undefined });
    st.lay = lay;
    const { nodeW, nodeH } = lay.opts;
    clear(vp);
    nodeEls.clear();
    edgeEls.length = 0;
    const bandsG = s('g', { class: 'kg-bands' });
    const edgesG = s('g', { class: 'kg-edges' });
    const nodesG = s('g', { class: 'kg-nodes' });
    vp.append(bandsG, edgesG, nodesG);
    bandRects = lay.bands;
    lay.bands.forEach((b, i) => {
      bandsG.append(s('rect', { class: `kg-band ${i % 2 ? 'odd' : ''}`, x: -4000, y: b.y, width: lay.width + 8000, height: b.h, rx: 0 }));
    });
    const pathSteps = st.mode === 'path' ? G.prereqPath(st.idx, st.target, statusOf) : null;
    const stepNo = new Map(pathSteps ? pathSteps.steps.map((x, i) => [x.id, i + 1]) : []);

    for (const e of st.idx.edges) {
      const a = lay.pos.get(e.from);
      const b = lay.pos.get(e.to);
      if (!a || !b) continue;
      const type = e.type || 'requires';
      const x1 = a.x + nodeW;
      const y1 = a.y + nodeH / 2;
      const x2 = b.x;
      const y2 = b.y + nodeH / 2;
      const d = type === 'requires' ? hcurve(x1, y1, x2 - 2, y2) : `M${a.x + nodeW / 2},${a.y + nodeH / 2} L${b.x + nodeW / 2},${b.y + nodeH / 2}`;
      const cross = a.section !== b.section;
      const p = s('path', { d, class: `ke ke-${type} ${cross ? 'cross' : ''}`, 'marker-end': type === 'requires' ? 'url(#kg-arr)' : null });
      edgesG.append(p);
      edgeEls.push({ e, el: p, type });
    }

    for (const id of lay.pos.keys()) {
      const n = st.idx.byId.get(id);
      const p = lay.pos.get(id);
      const no = stepNo.get(id);
      const ringR = 9;
      const g = s('g', { class: `kn st-${n.status} ${st.today.has(id) ? 'today' : ''}`, transform: `translate(${p.x},${p.y})`, tabindex: 0, role: 'button', 'data-id': id, 'aria-label': `${n.title}, ${STATUS[n.status] || n.status}, освоение ${pct(n.mastery)}` },
        s('title', { text: `${n.title}\n${STATUS[n.status] || n.status} · освоение ${pct(n.mastery)}${n.turn ? ` · виток ${n.turn}` : ''}` }),
        s('rect', { class: 'kn-box', width: nodeW, height: nodeH, rx: 7 }),
        s('circle', { class: 'kn-track', cx: 16, cy: nodeH / 2, r: ringR }),
        s('path', { class: 'kn-ring', d: arc(16, nodeH / 2, ringR, n.mastery) }),
        no ? s('text', { class: 'kn-no', x: 16, y: nodeH / 2 + 3.5, 'text-anchor': 'middle', text: String(no) }) : null,
        s('text', { class: 'kn-label', x: 32, y: nodeH / 2 + 4, text: G.fitLabel(n.title, nodeW - 40 - (st.today.has(id) ? 10 : 0)) }),
        st.today.has(id) ? s('circle', { class: 'kn-today', cx: nodeW - 9, cy: 9, r: 3 }) : null);
      g.addEventListener('click', (ev) => {
        ev.stopPropagation();
        select(id);
      });
      g.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        st.sel = id;
        setMode('ego');
      });
      g.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          select(id);
        }
      });
      g.addEventListener('pointerenter', () => hover(id, true));
      g.addEventListener('pointerleave', () => hover(id, false));
      nodesG.append(g);
      nodeEls.set(id, g);
    }
    applyFilter();
    highlight();
    if (st.firstFit) {
      st.firstFit = false;
      requestAnimationFrame(() => fitAll());
    }
    placeBandLabels();
  }

  function placeBandLabels() {
    if (!st.pz) return;
    const t = st.pz.get();
    clear(labelsG);
    const H = svg.clientHeight || 600;
    for (const b of bandRects) {
      const y0 = t.y + b.y * t.k;
      const y1 = y0 + b.h * t.k;
      if (y1 < 0 || y0 > H) continue;
      const y = Math.max(y0 + Math.max(13, 16 * t.k), Math.min(16, y1 - 6));
      const g = s('g', { class: 'kg-blabel', transform: `translate(8,${y})` });
      const txt = s('text', { x: 6, y: 0, text: `${b.title} · ${b.count}` });
      g.append(s('rect', { x: 0, y: -12, rx: 4, height: 17, width: 12 + (b.title.length + String(b.count).length + 3) * 6.4 }), txt);
      labelsG.append(g);
    }
  }

  function applyFilter() {
    const f = st.filter;
    const active = f.turn != null || f.sections.size || f.today || f.statuses.size || (f.q && f.q.trim());
    const match = new Set();
    for (const [id, g] of nodeEls) {
      const ok = !active || G.matches(st.idx.byId.get(id), f, { today: st.today });
      if (ok) match.add(id);
      g.classList.toggle('dim', !ok);
      g.classList.toggle('hit', !!(f.q && f.q.trim()) && ok);
    }
    for (const x of edgeEls) {
      const dim = active && !(match.has(x.e.from) && match.has(x.e.to));
      x.el.classList.toggle('dim', dim);
    }
    st.match = match;
  }

  function highlight() {
    const sel = st.sel;
    for (const [id, g] of nodeEls) g.classList.toggle('sel', id === sel);
    for (const x of edgeEls) {
      const on = sel && (x.e.from === sel || x.e.to === sel);
      x.el.classList.toggle('hi', !!on);
      x.el.classList.toggle('show', !!on && x.type !== 'requires');
      if (x.type === 'requires') x.el.setAttribute('marker-end', on ? 'url(#kg-arr-hi)' : x.el.classList.contains('dim') ? 'url(#kg-arr-dim)' : 'url(#kg-arr)');
    }
    // выбранный узел и его рёбра - поверх
    const g = sel && nodeEls.get(sel);
    if (g) g.parentNode.append(g);
    for (const x of edgeEls) if (x.el.classList.contains('hi')) x.el.parentNode.append(x.el);
  }

  function hover(id, on) {
    for (const x of edgeEls) if (x.e.from === id || x.e.to === id) x.el.classList.toggle('hov', on);
  }

  function boxOf(ids) {
    const { nodeW, nodeH } = st.lay.opts;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of ids) {
      const p = st.lay.pos.get(id);
      if (!p) continue;
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x + nodeW); y1 = Math.max(y1, p.y + nodeH);
    }
    return Number.isFinite(x0) ? { x: x0 - 40, y: y0 - 30, w: x1 - x0 + 80, h: y1 - y0 + 40 } : null;
  }

  function fitAll(whole) {
    if (!st.lay) return;
    // Большой граф целиком нечитаем: при открытии держим масштаб, где видны подписи, и показываем левый верх.
    // «Вписать» показывает весь граф.
    const big = !whole && st.lay.pos.size > 60;
    st.pz.fit({ x: 0, y: 0, w: st.lay.width, h: st.lay.height }, { kMin: big ? 0.8 : 0.12, kMax: 1.1, align: big ? 'left' : 'center' });
  }
  function fitMatching() {
    const b = st.match && boxOf(st.match);
    if (b) st.pz.fit(b, { kMin: 0.35, kMax: 1.1 });
  }

  function select(id, { center } = {}) {
    st.sel = id;
    highlight();
    renderControls();
    renderSide();
    if (id && center && st.lay.pos.get(id)) {
      const p = st.lay.pos.get(id);
      st.pz.center(p.x + st.lay.opts.nodeW / 2, p.y, Math.max(st.pz.get().k, 0.9));
    }
  }

  // ── боковая панель ──
  async function renderSide() {
    if (st.mode === 'path' && st.target) return renderPath();
    if (!st.sel) return renderOverview();
    const id = st.sel;
    const gn = st.idx.byId.get(id);
    fill(side, nodeHead(gn), h('p', { class: 'faint small' }, 'Загружаю…'));
    let full = st.nodeCache.get(id);
    if (!full) {
      try {
        full = await api.get(`/api/node/${encodeURIComponent(id)}`);
        st.nodeCache.set(id, full);
      } catch (e) {
        full = { ...gn, error: e.message };
      }
    }
    if (st.sel !== id) return;
    renderNode(gn, full);
  }

  function nodeHead(n) {
    const sec = st.idx.sections.find((x) => x.id === n.section);
    return h('div', { class: 'stack-sm' },
      h('div', { class: 'spread' },
        h('span', { class: 'faint small' }, [sec ? sec.title : n.section, n.turn ? `виток ${n.turn}` : null].filter(Boolean).join(' · ')),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Закрыть', onclick: () => select(null) }, '✕')),
      h('h2', null, n.title),
      h('div', { class: 'row' }, statusBadge(n.status), h('span', { class: 'num small muted' }, `освоение ${pct(n.mastery)}`),
        n.est_minutes ? h('span', { class: 'faint small' }, `~${n.est_minutes} мин`) : null,
        st.today.has(n.id) ? h('span', { class: 'badge accent' }, 'сегодня') : null));
  }

  function section(title, ...body) {
    return h('section', { class: 'kg-sec' }, h('h3', null, title), ...body);
  }

  function nodeLink(id, extra) {
    const n = st.idx.byId.get(id);
    if (!n) return h('span', { class: 'faint' }, id);
    return h('button', { class: 'kg-link', type: 'button', onclick: () => select(id, { center: true }) },
      h('span', { class: `status-dot st-${n.status}` }), h('span', { class: 'grow' }, n.title), extra || h('span', { class: 'num faint small' }, pct(n.mastery)));
  }

  function renderNode(gn, n) {
    const skill = n.skill || gn.skill || n.id;
    const comps = n.components || {};
    const th = (st.data && st.data.thresholds) || {};
    const blocked = new Set(n.blocked_by || gn.blocked_by || []);
    const prereqs = (n.prereqs || []).map((p) => p.id || p);
    const deps = st.idx.reqOut.get(gn.id) || [];
    const cardsInfo = gn.cards || {};
    const trainers = n.trainers || [];
    const qs = (n.interview_questions || []).slice().sort((a, b) => (b.freq || 0) - (a.freq || 0));
    const maxFreq = Math.max(1, ...st.idx.nodes.map((x) => x.interview_freq || 0));
    const compRow = (label, v, note) => h('div', { class: 'kg-comp' }, h('span', { class: 'muted' }, label),
      v == null ? h('span', { class: 'faint small' }, note) : h('div', { class: 'kg-comp-v' }, h('div', { class: 'meter' }, h('i', { style: { width: `${Math.round(v * 100)}%` } })), h('span', { class: 'num small' }, pct(v))));

    fill(side, 
      nodeHead(gn),
      n.summary ? h('p', { class: 'kg-summary' }, n.summary) : null,
      n.error ? h('p', { class: 'notice small' }, `Не загрузил детали узла: ${n.error}`) : null,
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => setMode('ego') }, 'Окрестность'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => setMode('path') }, 'Путь к этой цели')),
      section('Учить с наставником',
        h('p', { class: 'faint small' }, 'Вставь команду в агента в папке обучалки'),
        cmd('Claude Code', `/learn ${skill}`),
        cmd('Codex', `$learn ${skill}`)),
      section('Освоение',
        h('div', { class: 'kg-mastery' }, h('div', { class: 'meter good' }, h('i', { style: { width: `${Math.round((gn.mastery || 0) * 100)}%` } })), h('span', { class: 'num' }, pct(gn.mastery))),
        compRow('Карточки', comps.cards, cardsInfo.total ? 'ещё не повторял' : 'карточек нет'),
        compRow('Компетенции', comps.comp, 'нет наблюдений'),
        compRow('Тренажёры', comps.trainer, trainers.length ? 'не решал' : 'тренажёров нет'),
        th.mastered ? h('p', { class: 'faint small' }, `Освоен от ${pct(th.mastered)}, следующие темы открываются от ${pct(th.unlock)}`) : null),
      prereqs.length ? section(`Нужно знать до · ${prereqs.length}`, h('div', { class: 'kg-links' }, ...prereqs.map((p) => nodeLink(p, blocked.has(p) ? h('span', { class: 'badge warn' }, 'мешает') : null)))) : null,
      deps.length ? section(`Открывает · ${deps.length}`, h('div', { class: 'kg-links' }, ...deps.map((d) => nodeLink(d)))) : null,
      section('Карточки',
        h('div', { class: 'spread' },
          h('span', { class: 'muted small' }, cardsInfo.total ? `${pl(cardsInfo.total, 'карточка', 'карточки', 'карточек')}, повторено ${cardsInfo.reviewed || 0}, к повтору ${cardsInfo.due || 0}` : 'Карточек пока нет'),
          cardsInfo.total ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => api.go('cards', { node: gn.id }) }, 'Повторить') : null)),
      section('Тренажёры',
        trainers.length
          ? h('div', { class: 'kg-links' }, ...trainers.map((t) => h('button', { class: 'kg-link', type: 'button', onclick: () => api.go('schema', { trainer: t.id }) },
            h('span', { class: 'badge' }, TYPE_TITLE[t.type] || t.type), h('span', { class: 'grow' }, t.title),
            h('span', { class: `num small ${t.best == null ? 'faint' : t.best >= 0.8 ? 'kg-good' : 'muted'}` }, t.best == null ? 'не решал' : pct(t.best)))))
          : h('p', { class: 'faint small' }, 'Для этой темы тренажёров нет')),
      section('На собесах',
        h('div', { class: 'kg-freq' }, h('div', { class: 'meter' }, h('i', { style: { width: `${Math.round(((gn.interview_freq || 0) / maxFreq) * 100)}%` } })),
          h('span', { class: 'num small muted' }, gn.interview_freq != null ? `частота ${gn.interview_freq}` : 'нет данных')),
        qs.length ? h('ul', { class: 'kg-qs' }, ...qs.slice(0, 5).map((q) => h('li', null, h('span', null, q.question), q.freq != null ? h('span', { class: 'num faint small' }, String(q.freq)) : null))) : null,
        qs.length ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => api.go('interview', { node: gn.id }) }, 'Тренировать вопросы') : null));
  }

  function cmd(label, text) {
    return h('div', { class: 'kg-cmd' }, h('span', { class: 'faint small' }, label), h('code', null, text),
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => api.copy(text) }, 'Копировать'));
  }

  function renderPath() {
    const p = G.prereqPath(st.idx, st.target, statusOf);
    const tn = st.idx.byId.get(st.target);
    const next = p.next ? st.idx.byId.get(p.next) : null;
    fill(side, 
      h('div', { class: 'spread' }, h('span', { class: 'faint small' }, 'Путь к цели'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => setMode('all') }, 'Весь граф')),
      h('h2', null, tn.title),
      h('p', { class: 'muted small' }, p.todo ? `Осталось ${p.todo} из ${p.total}: иди сверху вниз, номер на узле - шаг.` : 'Все шаги освоены.'),
      next ? h('div', { class: 'kg-next' }, h('span', { class: 'faint small' }, 'Следующий шаг'), nodeLink(next.id)) : null,
      h('ol', { class: 'kg-path' }, ...p.steps.map((x) => h('li', { class: x.done ? 'done' : '' }, nodeLink(x.id, x.target ? h('span', { class: 'badge accent' }, 'цель') : null)))));
  }

  function renderOverview() {
    const nodes = st.idx.nodes;
    const todayNodes = nodes.filter((n) => st.today.has(n.id));
    const counts = Object.fromEntries(G.STATUSES.map((k) => [k, nodes.filter((n) => n.status === k).length]));
    const avg = nodes.length ? nodes.reduce((a, n) => a + (n.mastery || 0), 0) / nodes.length : 0;
    fill(side, 
      h('h2', null, 'Карта знаний'),
      h('p', { class: 'muted small' }, `${pl(nodes.length, 'тема', 'темы', 'тем')} в ${pl(st.idx.sections.length, 'секции', 'секциях', 'секциях')}. Среднее освоение ${pct(avg)}.`),
      h('div', { class: 'kg-counts' }, ...G.STATUSES.map((k) => h('div', { class: 'kg-count' }, h('span', { class: `kg-sw sw-${k}` }), h('span', { class: 'num' }, String(counts[k])), h('span', { class: 'faint small' }, STATUS[k])))),
      section('Как читать',
        h('ul', { class: 'kg-help small muted' },
          h('li', null, 'Стрелка ведёт от темы, которую надо знать раньше, к следующей.'),
          h('li', null, 'Кольцо слева - освоение: карточки, компетенции и тренажёры.'),
          h('li', null, 'Серая тема закрыта: сначала освой то, что нужно до неё.'),
          h('li', null, 'Клик - детали, двойной клик - окрестность темы.'))),
      todayNodes.length ? section('Сегодня в плане', h('div', { class: 'kg-links' }, ...todayNodes.map((n) => nodeLink(n.id)))) : null,
      st.data.errors && st.data.errors.length ? h('div', { class: 'notice small' }, 'Замечания к контенту:', h('ul', null, ...st.data.errors.slice(0, 5).map((e) => h('li', null, typeof e === 'string' ? e : e.message || JSON.stringify(e))))) : null);
  }

  const startNode = api.params && api.params().node;
  if (startNode) st.sel = startNode;
  load().then(() => {
    if (st.sel && st.lay && st.lay.pos.get(st.sel)) requestAnimationFrame(() => requestAnimationFrame(() => select(st.sel, { center: true })));
  }).catch((e) => {
    fill(root, h('div', { class: 'notice' }, `Граф не загрузился: ${e.message}`));
  });
  let pending = null;
  const reload = () => {
    clearTimeout(pending);
    pending = setTimeout(() => load().catch(() => {}), 120);
  };
  const off = null;
  const onResize = () => placeBandLabels();
  window.addEventListener('resize', onResize);

  return {
    update(detail) {
      // оболочка зовёт update(detail) на изменения с диска и из БД; {params} - переход к узлу
      const params = detail && detail.params;
      const id = params && (params.node || params.id);
      if (id && st.idx && st.idx.byId.has(id)) select(id, { center: true });
      else if (!params) reload();
    },
    open(params) {
      this.update({ params });
    },
    unmount() {
      clearTimeout(pending);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      if (typeof off === 'function') off();
    },
  };
}

window.RecallApp.register({ id: 'graph', title: 'Граф', order: 20, mount });
