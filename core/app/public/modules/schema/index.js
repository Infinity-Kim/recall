// Вкладка «Тренажёры»: список, редактор схем (schema) и тренажёры estimate, scenario, order.
import { h, clear, pct, pl, empty } from '/lib/ui.js';
import { useCss, fill } from './svg.js';
import { lib, catalog, TYPES } from './lib.js';
import { mountSchemaEditor } from './editor.js';
import { mountEstimate, mountScenario, mountOrder } from './quiz.js';

useCss('/modules/schema/schema.css');

const ORDER = ['schema', 'estimate', 'scenario', 'order'];

function mount(el, api) {
  const st = { view: 'list', id: null, filter: 'all', child: null, list: null };
  const root = h('div', { class: 'tr' });
  fill(el, root);

  async function showList() {
    st.view = 'list';
    st.id = null;
    dispose();
    let data;
    try {
      data = await api.get('/api/trainers');
    } catch (e) {
      fill(root, h('div', { class: 'notice' }, `Список тренажёров не загрузился: ${e.message}`));
      return;
    }
    if (st.view !== 'list') return;
    st.list = data.trainers || [];
    renderList(data);
  }

  function renderList(data) {
    const list = st.list;
    if (!list.length) {
      fill(root, empty('Тренажёров пока нет', 'Они лежат в папке trainers/ обучалки: schema, estimate, scenario, order.'));
      return;
    }
    const types = ORDER.filter((t) => list.some((x) => x.type === t));
    const solved = list.filter((x) => x.best != null && x.best >= 0.8).length;
    const tabs = h('div', { class: 'seg' }, ...['all', ...types].map((t) => h('button', {
      class: 'btn btn-sm', type: 'button', 'aria-pressed': String(st.filter === t),
      onclick: () => { st.filter = t; renderList(data); },
    }, t === 'all' ? `Все · ${list.length}` : `${TYPES[t] ? TYPES[t].many : t} · ${list.filter((x) => x.type === t).length}`)));
    const groups = (st.filter === 'all' ? types : [st.filter]).map((t) => {
      const items = list.filter((x) => x.type === t).sort((a, b) => (a.turn ?? 9) - (b.turn ?? 9) || a.title.localeCompare(b.title));
      return h('section', { class: 'panel tr-group' },
        h('div', { class: 'panel-head' }, h('h2', null, TYPES[t] ? TYPES[t].many : t), h('span', { class: 'meta' }, TYPES[t] ? TYPES[t].about : '')),
        h('div', { class: 'list' }, ...items.map((x) => h('button', { class: 'tr-row list-item', type: 'button', onclick: () => nav(x.id) },
          h('div', { class: 'stack-sm grow' },
            h('span', { class: 'tr-title' }, x.title),
            h('span', { class: 'faint small' }, [x.turn ? `виток ${x.turn}` : null, (x.nodes || []).join(', ')].filter(Boolean).join(' · '))),
          h('span', { class: 'faint small num' }, x.attempts ? pl(x.attempts, 'попытка', 'попытки', 'попыток') : 'не решал'),
          scoreBadge(x.best)))));
    });
    fill(root, 
      h('div', { class: 'spread tr-head' },
        h('div', { class: 'stack-sm' }, h('h1', null, 'Тренажёры'), h('span', { class: 'muted small' }, `Решено на 80 % и выше: ${solved} из ${list.length}`)),
        tabs),
      data.errors && data.errors.length ? h('div', { class: 'notice small' }, 'Тренажёры с ошибками формата:', h('ul', null, ...data.errors.slice(0, 6).map((e) => h('li', null, typeof e === 'string' ? e : e.message || JSON.stringify(e))))) : null,
      h('div', { class: 'stack' }, ...groups));
  }

  async function open(id) {
    st.view = 'trainer';
    st.id = id;
    dispose();
    fill(root, h('p', { class: 'faint' }, 'Загружаю тренажёр…'));
    let t;
    try {
      t = await api.get(`/api/trainers/${encodeURIComponent(id)}`);
    } catch (e) {
      fill(root, back(), h('div', { class: 'notice' }, `Тренажёр ${id} не загрузился: ${e.message}`));
      return;
    }
    if (st.id !== id) return;
    const host = h('div', { class: 'tr-host' });
    st.head = header(t);
    fill(root, st.head, host);
    const ctx = { api, back: () => nav(null), saved: (r) => onSaved(t, r) };
    try {
      if (t.type === 'schema') {
        const [V, cat] = await Promise.all([lib(api, 'validate'), catalog(api)]);
        st.child = mountSchemaEditor(host, t, { ...ctx, V, catalog: cat });
      } else if (t.type === 'estimate' || t.type === 'scenario' || t.type === 'order') {
        const Gr = await lib(api, 'grade');
        const fn = { estimate: mountEstimate, scenario: mountScenario, order: mountOrder }[t.type];
        st.child = fn(host, t, { ...ctx, G: Gr });
      } else {
        host.append(h('div', { class: 'notice' }, `Тип тренажёра ${t.type} не поддерживается: schema, estimate, scenario, order.`));
      }
    } catch (e) {
      host.append(h('div', { class: 'notice' }, `Ошибка тренажёра: ${e.message}`));
      console.error(e);
    }
  }

  function onSaved(t, r) {
    api.toast && api.toast(`Попытка сохранена: ${pct(r.score)}`);
    // Шапка показывает число попыток и лучшую: обновляем сразу, не дожидаясь перечитывания.
    t.attempts = [...(t.attempts || []), { score: r.score }];
    if (st.head && st.head.isConnected && st.id === t.id) {
      const next = header(t);
      st.head.replaceWith(next);
      st.head = next;
    }
  }

  // адрес вкладки: #/schema?trainer=<id>; оболочка при смене адреса монтирует модуль заново
  function nav(id) {
    if (api.go) api.go('schema', id ? { trainer: id } : {});
    else if (id) open(id);
    else showList();
  }

  function back() {
    return h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => nav(null) }, '← Все тренажёры');
  }

  function header(t) {
    const best = (t.attempts || []).reduce((m, a) => (a.score != null && (m == null || a.score > m) ? a.score : m), null);
    return h('div', { class: 'tr-top' },
      back(),
      h('div', { class: 'spread' },
        h('div', { class: 'stack-sm' },
          h('div', { class: 'row' }, h('span', { class: 'badge' }, TYPES[t.type] ? TYPES[t.type].title : t.type), t.turn ? h('span', { class: 'faint small' }, `виток ${t.turn}`) : null,
            ...(t.nodes || []).map((n) => h('button', { class: 'chip', type: 'button', title: 'Открыть в графе', onclick: () => api.go('graph', { node: n }) }, n))),
          h('h1', null, t.title)),
        h('div', { class: 'row' }, h('span', { class: 'faint small' }, t.attempts && t.attempts.length ? `${pl(t.attempts.length, 'попытка', 'попытки', 'попыток')}, лучшая` : 'ещё не решал'), scoreBadge(best))));
  }

  function dispose() {
    if (st.child && st.child.unmount) st.child.unmount();
    st.child = null;
  }

  function route(params) {
    const id = params && (params.id || params.trainer);
    if (id) open(id);
    else if (params && params.list) showList();
  }

  const start = (api.params && api.params()) || {};
  if (start.trainer || start.id) route(start);
  else showList();

  return {
    // оболочка зовёт update(detail) на изменения с диска и из БД
    update(detail) {
      if (detail && detail.params) return route(detail.params);
      // список обновляем молча; открытый тренажёр не трогаем, чтобы не потерять работу
      if (st.view === 'list' && !(detail && detail.own)) showList();
    },
    open: route,
    unmount() {
      dispose();
    },
  };
}

export function scoreBadge(v) {
  if (v == null) return h('span', { class: 'badge' }, '-');
  const cls = v >= 0.8 ? 'good' : v >= 0.5 ? 'warn' : 'bad';
  return h('span', { class: `badge ${cls} num` }, pct(v));
}

window.RecallApp.register({ id: 'schema', title: 'Тренажёры', order: 30, mount });
