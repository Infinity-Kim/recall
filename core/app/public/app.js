// Оболочка recall: реестр модулей, вкладки, API, live-обновление (SSE), тема.
import { h, clear, pl, pct, dur, date, dateTime, hm, statusBadge, meter, md, empty, cmdLine } from '/lib/ui.js';

const CLIENT_ID = Math.random().toString(36).slice(2);
const view = document.getElementById('view');
const tabsEl = document.getElementById('tabs');
const liveEl = document.getElementById('live');

// ── API ──────────────────────────────────────────────────
async function request(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', 'x-client-id': CLIENT_ID },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) throw new Error((data && data.error) || `${res.status} ${res.statusText}`);
  return data;
}

const listeners = new Set();
function toast(text) {
  const t = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 2200);
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } }, text);
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(`Скопировано: ${text.length > 60 ? text.slice(0, 57) + '...' : text}`);
}

const api = {
  get: (p) => request('GET', p),
  post: (p, b) => request('POST', p, b ?? {}),
  patch: (p, b) => request('PATCH', p, b ?? {}),
  del: (p) => request('DELETE', p),
  /** on('update'|'change', fn) - изменения с диска и из БД; вернёт отписку */
  on(evt, fn) {
    if (evt !== 'update' && evt !== 'change') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  go: (id, params) => go(id, params),
  params: () => currentParams(),
  toast,
  copy,
  h,
  clientId: CLIENT_ID,
  meta: null,
};

// ── реестр модулей ───────────────────────────────────────
const modules = new Map();
let modulesLoaded = false;
const RecallApp = {
  register(mod) {
    if (!mod || !mod.id || typeof mod.mount !== 'function') {
      console.error('[recall] модуль без id или mount', mod);
      return;
    }
    modules.set(mod.id, { order: 50, ...mod });
    renderTabs();
    if (modulesLoaded && parseHash().id === mod.id && current.id !== mod.id) route();
  },
  modules,
  api,
};
window.RecallApp = RecallApp;

// ── маршрутизация: #/tab?k=v ─────────────────────────────
const current = { id: null, handle: null, el: null };
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [id, qs] = raw.split('?');
  return { id: id || 'today', params: Object.fromEntries(new URLSearchParams(qs || '')) };
}
function currentParams() {
  return parseHash().params;
}
function go(id, params) {
  const qs = params && Object.keys(params).length ? '?' + new URLSearchParams(params).toString() : '';
  const next = `#/${id}${qs}`;
  if (location.hash === next) route();
  else location.hash = next;
}

function renderTabs() {
  clear(tabsEl);
  const { id } = parseHash();
  for (const m of [...modules.values()].sort((a, b) => a.order - b.order)) {
    tabsEl.append(
      h('button', { class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(m.id === id), onclick: () => go(m.id) }, m.title)
    );
  }
  // на узком экране вкладки прокручиваются: держим активную в поле зрения
  const active = tabsEl.querySelector('[aria-selected="true"]');
  if (active && tabsEl.scrollWidth > tabsEl.clientWidth) tabsEl.scrollLeft = Math.max(0, active.offsetLeft - tabsEl.offsetLeft - 24);
}

function route() {
  const { id } = parseHash();
  const mod = modules.get(id);
  renderTabs();
  if (!mod) {
    if (!modulesLoaded) return; // модуль ещё грузится
    if (id !== 'today') return go('today');
    return;
  }
  if (current.handle && current.handle.unmount) {
    try {
      current.handle.unmount();
    } catch (e) {
      console.error(e);
    }
  }
  // диалог прошлой вкладки (например, «Новая вакансия») не должен пережить переход
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  clear(view);
  const el = h('div', { class: `tab-view tab-${mod.id}` });
  view.append(el);
  current.id = mod.id;
  current.el = el;
  current.handle = null;
  try {
    const r = mod.mount(el, api);
    if (r && typeof r.then === 'function') r.then((x) => current.el === el && (current.handle = x || null)).catch((e) => showError(el, e));
    else current.handle = r || null;
  } catch (e) {
    showError(el, e);
  }
}

function showError(el, e) {
  console.error(e);
  clear(el).append(h('div', { class: 'notice' }, h('strong', null, 'Ошибка: '), e.message || String(e)));
}

window.addEventListener('hashchange', route);

// ── live: SSE ───────────────────────────────────────────
let es;
let updateTimer = null;
let pendingDetail = null;
function connect() {
  es = new EventSource('/api/stream');
  es.addEventListener('hello', () => {
    liveEl.classList.add('on');
    liveEl.title = 'Связь с сервером есть: правки агента появятся сами';
  });
  es.addEventListener('change', (ev) => {
    let d = {};
    try {
      d = JSON.parse(ev.data);
    } catch {}
    pendingDetail = { ...d, own: d.origin === CLIENT_ID };
    clearTimeout(updateTimer);
    updateTimer = setTimeout(() => {
      const detail = pendingDetail;
      pendingDetail = null;
      for (const fn of listeners) {
        try {
          fn(detail);
        } catch (e) {
          console.error(e);
        }
      }
      if (current.handle && typeof current.handle.update === 'function') current.handle.update(detail);
      refreshBrand();
    }, 250);
  });
  es.onerror = () => {
    liveEl.classList.remove('on');
    liveEl.title = 'Нет связи с сервером, переподключаюсь';
  };
}

// ── тема и шапка ────────────────────────────────────────
document.getElementById('theme').addEventListener('click', () => {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('recall.theme', t);
});

async function refreshBrand() {
  try {
    const t = await api.get('/api/health');
    document.getElementById('brand-day').textContent = t.counts.nodes ? '' : 'контент ещё не собран';
  } catch {}
}

// ── общие помощники вкладок ─────────────────────────────
/** Простая вкладка: load() -> render(data). Перерисовка по update, кроме своих правок, если keepOnOwn. */
function simpleTab(el, load, render, { keepOnOwn = false } = {}) {
  let alive = true;
  const run = async () => {
    try {
      const data = await load();
      if (!alive) return;
      const scroll = window.scrollY;
      clear(el);
      render(el, data, run);
      window.scrollTo(0, scroll);
    } catch (e) {
      if (alive) showError(el, e);
    }
  };
  el.append(h('div', { class: 'faint small' }, 'Загрузка...'));
  run();
  return {
    update(d) {
      if (keepOnOwn && d && d.own) return;
      run();
    },
    unmount() {
      alive = false;
    },
  };
}

const TRAINER_TYPES = { schema: 'схема', estimate: 'оценка нагрузки', scenario: 'сценарий', order: 'порядок шагов' };
const KIND_TITLES = { review: 'Повторение', lesson: 'Урок', trainer: 'Тренажёр', interview: 'Собес', funnel: 'Воронка', livecoding: 'Код', checkpoint: 'Замер', ai: 'Агенты', other: 'Блок' };
const mentorCmd = (skill, arg) => [
  { label: 'Claude Code', text: `/${skill}${arg ? ' ' + arg : ''}` },
  { label: 'Codex', text: `$${skill}${arg ? ' ' + arg : ''}` },
];
function mentorCmds(skill, arg) {
  return h(
    'div',
    { class: 'stack-sm' },
    mentorCmd(skill, arg).map((c) => h('div', { class: 'row' }, h('span', { class: 'faint small cmd-label' }, c.label), h('div', { class: 'grow' }, cmdLine(c.text, api))))
  );
}

function trainerLink(t) {
  if (!t) return null;
  const hasSchema = (api.meta?.modules || []).includes('schema');
  return hasSchema ? () => go('schema', { trainer: t.id || t }) : null;
}

// ── Сегодня ─────────────────────────────────────────────
function planDoneKey(date) {
  return `recall.plan.${date}`;
}

function renderToday(el, t) {
  const done = new Set(JSON.parse(localStorage.getItem(planDoneKey(t.date)) || '[]'));
  const saveDone = () => localStorage.setItem(planDoneKey(t.date), JSON.stringify([...done]));

  if (t.warnings && t.warnings.length) {
    el.append(h('div', { class: 'notice', style: { marginBottom: '16px' } }, 'Файлы обучалки с ошибками разбора:', h('ul', null, t.warnings.slice(0, 5).map((w) => h('li', null, w)))));
  }

  const bar = h('div', { class: 'daybar', style: { '--n': t.total } });
  for (let i = 1; i <= t.total; i++) bar.append(h('i', { class: i < t.day ? 'past' : i === t.day ? 'now' : '', title: `День ${i}` }));
  el.append(
    h(
      'section',
      { class: 'panel day-panel' },
      h(
        'div',
        { class: 'day-head' },
        h(
          'div',
          null,
          h('div', { class: 'day-num' }, `День ${t.day} из ${t.total}`, t.overdue_days ? ` - план закончился ${t.overdue_days} дн. назад` : ''),
          h('h1', null, t.title || 'План дня'),
          t.goal ? h('p', { class: 'muted' }, t.goal) : null,
          t.plan_override ? h('p', { class: 'plan-override small' }, h('span', { class: 'badge warn' }, 'план перестроен'), t.plan_override.reason ? ` ${t.plan_override.reason}` : '') : null
        ),
        h('div', { class: 'faint small num' }, `Цель - оффер к ${date(t.goal_date)}, осталось ${pl(t.days_left, 'день', 'дня', 'дней')}`)
      ),
      bar
    )
  );

  const rdPanel = readinessPanel(t.readiness_view);
  if (rdPanel) {
    rdPanel.style.marginTop = '16px';
    el.append(rdPanel);
  }

  const grid = h('div', { class: 'grid grid-main', style: { marginTop: '16px' } });
  el.append(grid);
  const left = h('div', { class: 'stack' });
  const right = h('div', { class: 'stack' });
  grid.append(left, right);

  // план
  const plan = h('div', { class: 'plan' });
  let at = 0;
  t.plan.blocks.forEach((b, i) => {
    const key = `${i}:${b.kind}:${b.node || b.trainer || ''}`;
    const row = h('div', { class: `plan-row ${done.has(key) ? 'done' : ''}` });
    const check = h('input', {
      type: 'checkbox',
      class: 'check',
      checked: done.has(key),
      'aria-label': 'Сделано',
      onchange: (e) => {
        if (e.target.checked) done.add(key);
        else done.delete(key);
        saveDone();
        row.classList.toggle('done', e.target.checked);
      },
    });
    const action = planAction(b, t);
    row.append(
      h('div', null, h('div', { class: 'plan-time' }, `${hm(at)} - ${hm(at + (b.minutes || 0))}`), h('div', { class: 'plan-kind' }, KIND_TITLES[b.kind] || b.kind)),
      h('div', null, h('div', { class: 'plan-title' }, b.title), b.note ? h('div', { class: 'faint small' }, b.note) : null, b.skill ? h('div', { class: 'faint small mono' }, `/${b.skill} · $${b.skill}`) : null),
      h('div', { class: 'row' }, action, check)
    );
    at += b.minutes || 0;
    plan.append(row);
  });
  left.append(
    h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, 'План на день'), h('span', { class: 'meta num' }, `${hm(t.plan.minutes)} из 3:00`)),
      t.plan.blocks.length ? plan : empty('План пуст', 'Граф и учебный план ещё не собраны. Попроси наставника собрать их.')
    )
  );

  // узлы дня
  if (t.nodes_today.length) {
    left.append(
      h(
        'section',
        { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, 'Темы дня'), h('span', { class: 'meta' }, pl(t.nodes_today.length, 'узел', 'узла', 'узлов'))),
        h(
          'div',
          { class: 'list' },
          t.nodes_today.map((n) =>
            h(
              'div',
              { class: 'list-item spread' },
              h('div', { class: 'grow' }, h('div', { class: 'row' }, h('strong', null, n.title), statusBadge(n.status)), n.summary ? h('div', { class: 'muted small' }, n.summary) : null),
              h('div', { style: { width: '120px' } }, meter(n.mastery, n.status === 'mastered' ? 'good' : ''), h('div', { class: 'faint small num', style: { textAlign: 'right' } }, pct(n.mastery)))
            )
          )
        )
      )
    );
  }

  // доказательства роста
  right.append(growthPanel(t.growth));

  // повторения
  right.append(
    h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Повторения'), h('span', { class: 'meta num' }, `${t.review.due} к повторению · ${t.review.new} новых`)),
      t.review.due + t.review.new
        ? h('button', { class: 'btn btn-primary', type: 'button', onclick: () => go('cards') }, 'Начать сессию')
        : h('p', { class: 'muted' }, 'На сегодня всё повторено. Следующие карточки появятся по расписанию FSRS.')
    )
  );

  // тренажёр дня
  if (t.trainer_of_day) {
    const tr = t.trainer_of_day;
    const open = trainerLink(tr);
    right.append(
      h(
        'section',
        { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, 'Тренажёр дня'), h('span', { class: 'meta' }, TRAINER_TYPES[tr.type] || tr.type)),
        h('p', null, tr.title),
        tr.best != null ? h('p', { class: 'faint small' }, `Лучший результат: ${pct(tr.best)}`) : null,
        open ? h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { class: 'btn', type: 'button', onclick: open }, 'Открыть')) : null
      )
    );
  }

  // воронка
  const f = t.funnel;
  right.append(
    h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Воронка'), h('span', { class: 'meta num' }, `откликов сегодня ${f.applied_today} из ${f.daily_target}`)),
      meter(f.daily_target ? f.applied_today / f.daily_target : 0, f.applied_today >= f.daily_target ? 'good' : ''),
      h('p', { style: { marginTop: '10px' } }, f.next_step),
      h('button', { class: 'btn btn-sm', type: 'button', style: { marginTop: '10px' }, onclick: () => go('offer') }, 'К воронке')
    )
  );

  // собес
  if (t.interview.length) {
    right.append(
      h(
        'section',
        { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, 'Вопросы собеса'), h('span', { class: 'meta' }, 'по частоте')),
        h(
          'div',
          { class: 'list' },
          t.interview.map((q) => h('div', { class: 'list-item' }, h('a', { href: `#/interview?q=${encodeURIComponent(q.id)}` }, q.question), q.freq ? h('span', { class: 'faint small' }, ` · встречался ${q.freq} раз`) : null))
        )
      )
    );
  }

  // лайвкодинг - без акцента, только если задачи есть
  if (t.livecoding) {
    const lc = t.livecoding;
    right.append(
      h(
        'section',
        { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, 'Задача на код'), h('span', { class: 'meta' }, lc.status === 'tried' ? `лучший ${pct(lc.best)}` : 'не решена')),
        h('p', null, lc.title),
        lc.summary ? h('p', { class: 'muted small' }, lc.summary) : null,
        h('div', { style: { marginTop: '8px' } }, cmdLine(lc.command, api))
      )
    );
  }
}

function planAction(b, t) {
  const btn = (label, fn) => h('button', { class: 'btn btn-sm', type: 'button', onclick: fn }, label);
  switch (b.kind) {
    case 'review':
      return btn('Карточки', () => go('cards'));
    case 'trainer': {
      const open = trainerLink(b.trainer);
      return open ? btn('Открыть', open) : null;
    }
    case 'interview':
      return btn('Собес', () => go('interview'));
    case 'funnel':
      return btn('Воронка', () => go('offer'));
    case 'lesson':
      if (b.skill) return btn('Команда', () => copy(`/${b.skill}`));
      return b.node && modules.has('graph') ? btn('Узел', () => go('graph', { node: b.node })) : null;
    default:
      return null;
  }
}

/** Плашка готовности: readiness, шанс оффера, топ-3 темы, что тянут вниз (ссылки в граф). */
function readinessPanel(rd) {
  if (!rd || rd.readiness == null) return null;
  const top = (rd.top_gaps || []).slice(0, 3);
  const cls = rd.ready ? 'good' : rd.readiness >= 0.6 ? 'warn' : 'bad';
  return h(
    'section',
    { class: 'panel readiness-panel' },
    h(
      'div',
      { class: 'panel-head' },
      h('h2', null, `Готовность к собесу: ${pct(rd.readiness)}, шанс оффера: ${pct(rd.p_offer)}`),
      h('span', { class: `badge ${cls}` }, rd.ready ? 'можно на отклики' : `цель: готовность ${pct(rd.threshold.ready)}, оффер ${pct(rd.threshold.p_offer)}`)
    ),
    top.length
      ? h(
          'div',
          null,
          h('div', { class: 'faint small' }, 'Сильнее всего тянут вниз:'),
          h(
            'ol',
            { class: 'readiness-gaps' },
            top.map((g) =>
              h(
                'li',
                null,
                h('a', { href: `#/graph?node=${encodeURIComponent(g.id)}` }, g.title),
                h('span', { class: 'faint small num' }, ` - освоено ${pct(g.mastery)}, недобор ${pct(g.gap_share, 1)}`)
              )
            )
          )
        )
      : null,
    h('p', { class: 'faint small' }, `Модель: ${rd.interview.loops} собеса по ${rd.interview.questions} вопросов, проход от ${pct(rd.interview.pass_ratio)} верных, ${rd.interview.runs} прогонов`)
  );
}

function growthPanel(g) {
  const s = g.summary;
  const body = g.items.length
    ? h('ul', { class: 'growth' }, g.items.map((i) => h('li', { class: `growth-${i.kind}` }, i.text)))
    : h('p', { class: 'muted' }, 'Здесь будут факты: решённые сами тренажёры, рост компетенций «было - стало», вопросы собеса, где оценка выросла. Первый решённый тренажёр появится здесь сразу.');
  return h(
    'section',
    { class: 'panel growth-panel' },
    h('div', { class: 'panel-head' }, h('h2', null, 'Доказательства роста'), h('span', { class: 'meta num' }, `освоено узлов ${s.nodes_mastered} из ${s.nodes_total}`)),
    body,
    s.reviews ? h('p', { class: 'faint small', style: { marginTop: '8px' } }, `Повторений всего ${s.reviews}, вспомнил ${s.recalled}`) : null
  );
}

RecallApp.register({
  id: 'today',
  title: 'Сегодня',
  order: 10,
  mount: (el) =>
    simpleTab(
      el,
      async () => {
        const [t, rd] = await Promise.all([api.get('/api/today'), api.get('/api/readiness').catch(() => null)]);
        return { ...t, readiness_view: rd };
      },
      renderToday
    ),
});

// ── Карточки ────────────────────────────────────────────
function clozeHtml(front, reveal) {
  const parts = [];
  let last = 0;
  const re = /\{\{c\d+::(.+?)(?:::(.+?))?\}\}/g;
  let m;
  while ((m = re.exec(front))) {
    parts.push(document.createTextNode(front.slice(last, m.index)));
    parts.push(reveal ? h('span', { class: 'cloze-ans' }, m[1]) : h('span', { class: 'cloze-gap', title: m[2] || '' }, m[2] ? `[${m[2]}]` : '____'));
    last = re.lastIndex;
  }
  parts.push(document.createTextNode(front.slice(last)));
  return parts;
}

function mountCards(el) {
  let queue = [];
  let idx = 0;
  let revealed = false;
  let picked = null;
  let reviewed = 0;
  let stats = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let busy = false;
  const node = api.params().node;

  const load = async (extra = false) => {
    const qs = new URLSearchParams({ limit: '100' });
    if (node) qs.set('node', node);
    if (node && extra === true) qs.set('extra_new', '1');
    const d = await api.get(`/api/due?${qs}`);
    queue = d.cards;
    idx = 0;
    revealed = false;
    picked = null;
    render(d);
  };

  const rate = async (g) => {
    const c = queue[idx];
    if (!c || busy) return;
    busy = true;
    try {
      await api.post('/api/review', { card_id: c.id, rating: g });
      stats[g] += 1;
      reviewed += 1;
      idx += 1;
      revealed = false;
      picked = null;
      render();
    } catch (e) {
      toast(e.message);
    } finally {
      busy = false;
    }
  };

  const onKey = (e) => {
    if (e.target.matches('input, textarea, select')) return;
    const c = queue[idx];
    if (!c) return;
    if (!revealed && (e.key === ' ' || e.key === 'Enter') && c.type !== 'choice') {
      e.preventDefault();
      revealed = true;
      render();
    } else if (!revealed && c.type === 'choice' && /^[1-9]$/.test(e.key)) {
      const i = Number(e.key) - 1;
      if (i < (c.choices || []).length) {
        picked = i;
        revealed = true;
        render();
      }
    } else if (revealed && /^[1-4]$/.test(e.key)) {
      e.preventDefault();
      rate(Number(e.key));
    }
  };
  document.addEventListener('keydown', onKey);

  function render(d) {
    clear(el);
    const total = queue.length;
    const c = queue[idx];
    const wrap = h('div', { class: 'flash' });
    el.append(wrap);
    if (!c) {
      wrap.append(
        h(
          'section',
          { class: 'panel' },
          reviewed
            ? empty(
                `Сессия закончена: ${pl(reviewed, 'карточка', 'карточки', 'карточек')}`,
                `Не вспомнил ${stats[1]}, трудно ${stats[2]}, вспомнил ${stats[3]}, легко ${stats[4]}. Следующие повторения FSRS поставит сам.`,
                h('button', { class: 'btn', type: 'button', onclick: () => load() }, 'Проверить ещё')
              )
            : node
            ? d?.new_extra
              ? empty(
                  'По этой теме сейчас нечего повторять',
                  `Новых карточек темы: ${d.new_extra}. Они сверх дневного лимита (${d.new_limit}) - можно начать сейчас.`,
                  h('div', { class: 'row' },
                    h('button', { class: 'btn btn-primary', type: 'button', onclick: () => load(true).catch((e) => toast(e.message)) }, 'Учить новые по теме'),
                    h('button', { class: 'btn', type: 'button', onclick: () => go('cards') }, 'Все карточки'))
                )
              : empty('По этой теме сейчас нечего повторять', 'Новых карточек по теме нет, повторения FSRS поставит в срок.', h('button', { class: 'btn', type: 'button', onclick: () => go('cards') }, 'Все карточки'))
            : empty('Карточек к повторению нет', d && d.new_total > d.new_count ? `Лимит новых на сегодня (${d.new_limit}) выбран. Завтра будут ещё.` : 'Новые карточки появятся, когда агент добавит их в learning/cards или откроются новые узлы.')
        )
      );
      return;
    }
    wrap.append(
      h('div', { class: 'session-bar' }, h('span', { class: 'faint small num' }, `${idx + 1} / ${total}`), meter(idx / total), h('span', { class: 'faint small' }, c.node_title || c.node || ''))
    );
    const card = h('section', { class: 'panel flash-card' });
    wrap.append(card);
    const stateName = c.state ? { new: 'новая', learning: 'изучение', review: 'повторение', relearning: 'переучивание' }[c.state.state_name] : 'новая';
    card.append(h('div', { class: 'row faint small' }, h('span', { class: 'badge' }, stateName), (c.tags || []).includes('mistake') ? h('span', { class: 'badge warn' }, 'из журнала ошибок') : null));

    if (c.type === 'cloze') card.append(h('div', { class: 'flash-front' }, clozeHtml(c.front, revealed)));
    else card.append(h('div', { class: 'flash-front' }, c.front));

    let suggest = null;
    if (c.type === 'choice') {
      const list = h('div', { class: 'choice' });
      (c.choices || []).forEach((txt, i) => {
        const cls = revealed ? (i === c.answer ? 'right' : i === picked ? 'wrong' : '') : '';
        list.append(
          h(
            'button',
            {
              type: 'button',
              class: cls,
              disabled: revealed,
              onclick: () => {
                picked = i;
                revealed = true;
                render();
              },
            },
            h('span', { class: 'key' }, String(i + 1)),
            txt
          )
        );
      });
      card.append(list);
      if (revealed) {
        suggest = picked === c.answer ? 3 : 1;
        if (c.explain) card.append(h('div', { class: 'flash-back' }, c.explain));
      }
    } else if (revealed) {
      if (c.back) card.append(h('div', { class: 'flash-back' }, md(c.back)));
    }

    if (!revealed && c.type !== 'choice') {
      card.append(h('div', null, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ((revealed = true), render()) }, 'Показать ответ ', h('kbd', null, 'пробел'))));
    }
    if (revealed) {
      const labels = { 1: 'Не вспомнил', 2: 'Трудно', 3: 'Вспомнил', 4: 'Легко' };
      card.append(
        h(
          'div',
          { class: 'rate' },
          [1, 2, 3, 4].map((g) =>
            h(
              'button',
              { class: `btn r${g} ${suggest === g ? 'suggest' : ''}`, type: 'button', onclick: () => rate(g) },
              h('span', null, `${g} · ${labels[g]}`),
              h('small', null, c.intervals ? dur(c.intervals[g]) : '')
            )
          )
        )
      );
    }
  }

  load().catch((e) => showError(el, e));
  return {
    update(d) {
      // во время сессии не сбиваем карточку; пустой экран обновляем
      if (d && d.own) return;
      if (!queue[idx]) load().catch(() => {});
    },
    unmount() {
      document.removeEventListener('keydown', onKey);
    },
  };
}

RecallApp.register({ id: 'cards', title: 'Карточки', order: 20, mount: mountCards });

// ── Собес ───────────────────────────────────────────────
function mountInterview(el) {
  let data = null;
  let track = localStorage.getItem('recall.iv.track') || '';
  let selected = api.params().q || null;
  const fromNode = api.params().node || null;
  let draft = '';
  let showPlan = false;
  let alive = true;

  const load = async () => {
    data = await api.get(`/api/interview${track ? `?track=${encodeURIComponent(track)}` : ''}`);
    if (!selected && fromNode) {
      const hit = data.questions.find((q) => q.node === fromNode);
      if (hit) selected = hit.id;
    }
    if (!selected || !data.questions.some((q) => q.id === selected)) {
      const next = await api.get(`/api/interview/next${track ? `?track=${encodeURIComponent(track)}` : ''}`);
      selected = next.questions[0]?.id || null;
    }
    if (alive) render();
  };

  const select = (id) => {
    selected = id;
    draft = '';
    showPlan = false;
    render();
  };

  function render() {
    clear(el);
    if (!data.questions.length && !track) {
      el.append(h('section', { class: 'panel' }, empty('Банк вопросов пуст', 'Вопросы появятся в learning/interview-bank.json - их собирает наставник.')));
      return;
    }
    const tracks = ['', 'fullstack', 'frontend', 'python', 'go', 'ai'];
    const head = h(
      'div',
      { class: 'spread', style: { marginBottom: '12px' } },
      h('h1', null, 'Собес'),
      h(
        'label',
        { class: 'row small muted' },
        'Трек',
        h(
          'select',
          {
            style: { width: 'auto' },
            onchange: (e) => {
              track = e.target.value;
              localStorage.setItem('recall.iv.track', track);
              selected = null;
              load();
            },
          },
          tracks.map((t) => h('option', { value: t, selected: t === track }, t || 'все'))
        )
      )
    );
    el.append(head);
    const grid = h('div', { class: 'iv' });
    el.append(grid);
    const list = h('div', { class: 'panel iv-list' });
    for (const q of data.questions) {
      const grade = q.last_grade ? h('span', { class: `badge ${q.last_grade >= 3 ? 'good' : q.last_grade === 2 ? 'warn' : 'bad'}` }, `${q.last_grade}/4`) : null;
      list.append(
        h(
          'button',
          { class: 'iv-item', type: 'button', 'aria-current': String(q.id === selected), onclick: () => select(q.id) },
          h('div', { class: 'spread' }, h('span', { class: 'iv-q' }, q.question), h('span', { class: 'freq', title: 'Сколько раз встречался на собесах' }, q.freq ?? '')),
          h('div', { class: 'row faint small' }, [q.level, q.node].filter(Boolean).join(' · '), grade)
        )
      );
    }
    grid.append(list);
    const q = data.questions.find((x) => x.id === selected);
    grid.append(q ? questionPanel(q) : h('section', { class: 'panel' }, empty('Выбери вопрос слева')));
  }

  function questionPanel(q) {
    const ta = h('textarea', {
      placeholder: 'Ответь так, как сказал бы на собесе: сначала суть в 1-2 фразах, потом детали и пример',
      oninput: (e) => (draft = e.target.value),
    });
    ta.value = draft;
    const panel = h('section', { class: 'panel stack' });
    panel.append(
      h('div', null, h('div', { class: 'faint small' }, [q.level, q.node, q.freq ? `встречался ${q.freq} раз` : null].filter(Boolean).join(' · ')), h('h2', { style: { fontSize: '18px', marginTop: '4px' } }, q.question)),
      ta
    );
    if (!showPlan) {
      panel.append(h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ((showPlan = true), render()) }, 'Сверить с планом ответа')));
    } else {
      if (q.answer_outline?.length) panel.append(h('div', null, h('h3', null, 'План сильного ответа'), h('ol', { class: 'outline' }, q.answer_outline.map((x) => h('li', null, x)))));
      if (q.red_flags?.length) panel.append(h('div', null, h('h3', null, 'Red flags - так не отвечать'), h('ul', { class: 'outline flags' }, q.red_flags.map((x) => h('li', null, x)))));
      if (q.followups?.length) panel.append(h('div', null, h('h3', null, 'Что спросят дальше'), h('ul', { class: 'outline' }, q.followups.map((x) => h('li', null, x)))));
      const labels = { 1: 'Не ответил', 2: 'Частично', 3: 'Ответил', 4: 'Уверенно, с примером' };
      panel.append(
        h(
          'div',
          null,
          h('h3', { style: { marginBottom: '6px' } }, 'Самооценка по плану'),
          h(
            'div',
            { class: 'rate' },
            [1, 2, 3, 4].map((g) =>
              h(
                'button',
                {
                  class: `btn r${g}`,
                  type: 'button',
                  onclick: async () => {
                    try {
                      await api.post(`/api/interview/${encodeURIComponent(q.id)}/grade`, { grade: g, answer: draft || null });
                      toast('Записано');
                      const next = await api.get(`/api/interview/next${track ? `?track=${encodeURIComponent(track)}` : ''}`);
                      selected = next.questions[0]?.id || selected;
                      draft = '';
                      showPlan = false;
                      await load();
                    } catch (e) {
                      toast(e.message);
                    }
                  },
                },
                h('span', null, `${g} · ${labels[g]}`)
              )
            )
          )
        )
      );
    }
    panel.append(h('div', null, h('h3', { style: { marginBottom: '6px' } }, 'Разобрать с наставником'), mentorCmds('mock-interview', q.id)));
    if (q.attempts) panel.append(h('p', { class: 'faint small' }, `Попыток ${q.attempts}, последняя оценка ${q.last_grade}/4, ${dateTime(q.last_ts)}`));
    return panel;
  }

  load().catch((e) => showError(el, e));
  return {
    update(d) {
      if (d && d.own) return;
      if (draft) return; // не сбивать набор ответа
      load().catch(() => {});
    },
    unmount() {
      alive = false;
    },
  };
}
RecallApp.register({ id: 'interview', title: 'Собес', order: 50, mount: mountInterview });

// ── Оффер ───────────────────────────────────────────────
function jobDialog(stages, job, onDone) {
  const f = {};
  const field = (name, label, attrs = {}) => {
    const input = h('input', { name, value: job?.[name] ?? '', ...attrs });
    f[name] = input;
    return h('label', { class: 'field' }, label, input);
  };
  const stageSel = h('select', { name: 'stage' }, stages.map((s) => h('option', { value: s.id, selected: (job?.stage || 'found') === s.id }, s.title)));
  const notes = h('textarea', { name: 'notes', style: { minHeight: '70px' } });
  notes.value = job?.notes || '';
  const dlg = h(
    'dialog',
    null,
    h(
      'form',
      { method: 'dialog' },
      h(
        'div',
        { class: 'dialog-body' },
        h('h2', null, job ? job.company : 'Новая вакансия'),
        h('div', { class: 'grid grid-2' }, field('company', 'Компания', { required: true }), field('role', 'Роль')),
        h('div', { class: 'grid grid-2' }, field('source', 'Источник'), h('label', { class: 'field' }, 'Стадия', stageSel)),
        field('url', 'Ссылка', { type: 'url' }),
        h('div', { class: 'grid grid-2' }, field('salary_from', 'Вилка от, ₽', { type: 'number' }), field('salary_to', 'до, ₽', { type: 'number' })),
        h('div', { class: 'grid grid-2' }, field('next_action', 'Следующий шаг'), field('next_date', 'Когда', { type: 'date' })),
        h('label', { class: 'field' }, 'Заметки', notes)
      ),
      h(
        'div',
        { class: 'dialog-foot' },
        job
          ? h(
              'button',
              {
                class: 'btn btn-ghost',
                type: 'button',
                style: { marginRight: 'auto' },
                onclick: async () => {
                  await api.del(`/api/tracker/${job.id}`);
                  dlg.close();
                  onDone();
                },
              },
              'Удалить'
            )
          : null,
        h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Отмена'),
        h(
          'button',
          {
            class: 'btn btn-primary',
            type: 'submit',
            onclick: async (e) => {
              e.preventDefault();
              const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.value.trim()]));
              if (!body.company) return f.company.focus();
              body.notes = notes.value;
              body.stage = stageSel.value;
              try {
                if (job) await api.patch(`/api/tracker/${job.id}`, body);
                else await api.post('/api/tracker', body);
                dlg.close();
                onDone();
              } catch (err) {
                toast(err.message);
              }
            },
          },
          'Сохранить'
        )
      )
    )
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

function renderOffer(el, { tracker, plan }, reload) {
  const f = tracker.funnel;
  el.append(
    h(
      'div',
      { class: 'spread', style: { marginBottom: '12px' } },
      h('h1', null, 'Оффер'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => jobDialog(tracker.stages, null, reload) }, 'Добавить вакансию')
    )
  );
  const conv = (c) => h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, c.title), h('div', { class: 'stat-value' }, c.rate == null ? '-' : pct(c.rate)), h('div', { class: 'stat-sub num' }, `${c.to_n} из ${c.from_n}`));
  el.append(
    h(
      'div',
      { class: 'stats', style: { marginBottom: '12px' } },
      h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, 'Откликов сегодня'), h('div', { class: 'stat-value' }, `${f.applied_today} / ${f.daily_target}`), h('div', { class: 'stat-sub' }, `за 7 дней ${f.applied_week}`)),
      h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, 'В работе'), h('div', { class: 'stat-value' }, f.active), h('div', { class: 'stat-sub' }, `всего ${f.total}`)),
      f.conversions.map(conv)
    )
  );
  el.append(
    h(
      'div',
      { class: 'panel', style: { marginBottom: '12px' } },
      h('div', { class: 'row' }, h('strong', null, 'Следующий шаг:'), f.next_step),
      f.overdue.length
        ? h('ul', { class: 'outline small', style: { marginTop: '6px' } }, f.overdue.map((o) => h('li', { class: 'overdue-li' }, `${o.company}: ${o.next_action || 'шаг'} - ${date(o.next_date)}`)))
        : null
    )
  );
  const today = new Date().toISOString().slice(0, 10);
  const board = h('div', { class: 'board' });
  for (const s of tracker.stages) {
    const items = tracker.items.filter((i) => i.stage === s.id);
    const col = h('div', { class: `col col-${s.id}`, dataset: { stage: s.id } }, h('div', { class: 'col-head' }, h('span', null, s.title), h('span', { class: 'num' }, items.length)));
    col.addEventListener('dragover', (e) => {
      e.preventDefault();
      col.classList.add('drop');
    });
    col.addEventListener('dragleave', () => col.classList.remove('drop'));
    col.addEventListener('drop', async (e) => {
      e.preventDefault();
      col.classList.remove('drop');
      const id = e.dataTransfer.getData('text/plain');
      if (!id) return;
      try {
        await api.post(`/api/tracker/${id}/move`, { stage: s.id });
        reload();
      } catch (err) {
        toast(err.message);
      }
    });
    for (const j of items) {
      const salary = j.salary_from || j.salary_to ? `${j.salary_from ? Math.round(j.salary_from / 1000) : '?'}-${j.salary_to ? Math.round(j.salary_to / 1000) : '?'} тыс.` : null;
      const card = h(
        'button',
        { class: 'job', type: 'button', draggable: 'true', onclick: () => jobDialog(tracker.stages, j, reload) },
        h('span', { class: 'co' }, j.company),
        j.role ? h('span', { class: 'muted small' }, j.role) : null,
        salary ? h('span', { class: 'faint small num' }, salary) : null,
        j.next_action ? h('span', { class: `small ${j.next_date && j.next_date <= today ? 'overdue' : 'faint'}` }, `${j.next_action}${j.next_date ? ` · ${date(j.next_date)}` : ''}`) : null
      );
      card.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', String(j.id)));
      col.append(card);
    }
    board.append(col);
  }
  el.append(board);
  if (!tracker.items.length) el.append(h('p', { class: 'muted small', style: { marginTop: '8px' } }, 'Пусто. Добавь вакансию кнопкой выше или попроси наставника: recall state tracker add {...}. Карточки перетаскиваются между колонками.'));
  if (plan.markdown) {
    el.append(h('details', { class: 'panel', style: { marginTop: '16px' } }, h('summary', null, h('strong', null, 'План поиска работы (learning/offer-plan.md)')), md(plan.markdown)));
  }
}

RecallApp.register({
  id: 'offer',
  title: 'Оффер',
  order: 60,
  mount: (el) =>
    simpleTab(
      el,
      async () => {
        const [tracker, plan] = await Promise.all([api.get('/api/tracker'), api.get('/api/offer-plan')]);
        return { tracker, plan };
      },
      renderOffer
    ),
});

// ── Прогресс ────────────────────────────────────────────
function renderProgress(el, { p, g, lc, rd }, reload) {
  el.append(h('h1', { style: { marginBottom: '12px' } }, 'Прогресс'));
  const rdPanel = readinessPanel(rd);
  if (rdPanel) {
    rdPanel.style.marginBottom = '16px';
    el.append(rdPanel);
  }
  const stat = (label, value, sub) => h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), sub ? h('div', { class: 'stat-sub' }, sub) : null);
  el.append(
    h(
      'div',
      { class: 'stats' },
      stat('Узлов освоено', `${p.nodes.mastered} / ${p.nodes.total}`, `в работе ${p.nodes.learning}`),
      stat('Карточек видел', `${p.reviews.cards_seen} / ${p.reviews.cards_total}`, `повторений ${p.reviews.total}`),
      stat('Вспомнил за 7 дней', p.reviews.recall_rate_7d == null ? '-' : pct(p.reviews.recall_rate_7d)),
      stat('Тренажёры', p.trainers.attempts, p.trainers.avg_score != null ? `средний ${pct(p.trainers.avg_score)}` : 'попыток нет'),
      stat('Собес', p.interview.attempts, p.interview.avg_grade != null ? `средняя ${p.interview.avg_grade.toFixed(1)} из 4` : 'попыток нет')
    )
  );
  const grid = h('div', { class: 'grid grid-2', style: { marginTop: '16px' } });
  el.append(grid);
  const left = h('div', { class: 'stack' });
  const right = h('div', { class: 'stack' });
  grid.append(left, right);

  right.append(growthPanel(g));

  // повторения 14 дней
  const max = Math.max(1, ...p.reviews.days.map((d) => d.reviews));
  left.append(
    h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Повторения за 14 дней')),
      h('div', { class: 'bars' }, p.reviews.days.map((d) => h('div', { class: `b ${d.reviews ? '' : 'zero'}`, title: `${date(d.date)}: ${d.reviews}, вспомнил ${d.recalled}` }, h('i', { style: d.reviews ? { height: `${(d.reviews / max) * 100}%` } : {} })))),
      h('div', { class: 'bars-x' }, p.reviews.days.map((d, i) => h('span', null, i % 2 ? '' : date(d.date).split(' ')[0])))
    )
  );

  // разделы
  if (p.sections.length) {
    left.append(
      h(
        'section',
        { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, 'Разделы')),
        p.sections.map((s) => h('div', { class: 'metric-row' }, h('span', null, s.title, h('span', { class: 'faint small' }, ` · ${s.mastered}/${s.nodes}`)), meter(s.mastery, s.mastery >= 0.8 ? 'good' : ''), h('span', { class: 'num small' }, pct(s.mastery))))
      )
    );
  }

  // компетенции
  left.append(
    h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Компетенции'), h('span', { class: 'meta' }, 'оценка владения, сначала слабые')),
      p.competencies.length
        ? p.competencies.map((c) =>
            h(
              'div',
              { class: 'metric-row', title: c.nodes.map((n) => n.title).join(', ') },
              h('span', null, c.title || c.id, h('span', { class: 'faint small' }, c.observations ? ` · ${pl(c.observations, 'наблюдение', 'наблюдения', 'наблюдений')}` : ' · не проверялась')),
              meter(c.p_known, c.p_known >= 0.8 ? 'good' : ''),
              h('span', { class: 'num small' }, pct(c.p_known))
            )
          )
        : h('p', { class: 'muted' }, 'progress/competencies.json пуст.')
    )
  );

  // рефлексия
  const input = h('textarea', { placeholder: 'Что сегодня получилось сделать самому? Где застрял и что помогло?', style: { minHeight: '70px' } });
  right.append(
    h(
      'section',
      { class: 'panel stack-sm' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Рефлексия')),
      input,
      h(
        'div',
        null,
        h(
          'button',
          {
            class: 'btn btn-sm',
            type: 'button',
            onclick: async () => {
              if (!input.value.trim()) return input.focus();
              await api.post('/api/reflection', { text: input.value.trim() });
              toast('Записано в progress/reflection_log.json');
              reload();
            },
          },
          'Записать'
        )
      ),
      p.reflection.length
        ? h('div', { class: 'list' }, p.reflection.slice(0, 8).map((r) => h('div', { class: 'list-item small' }, h('span', { class: 'faint' }, `${date(r.date || r.ts)} · `), r.text || r.note || r.summary || JSON.stringify(r))))
        : null
    )
  );

  // ошибки
  right.append(
    h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Журнал ошибок'), h('span', { class: 'meta' }, 'повторяются как карточки')),
      p.mistakes.length
        ? h('div', { class: 'list' }, p.mistakes.slice(0, 10).map((m) => h('div', { class: 'list-item small' }, h('div', null, m.mistake || m.what || m.text || JSON.stringify(m)), m.fix ? h('div', { class: 'muted' }, m.fix) : null)))
        : h('p', { class: 'muted' }, 'Пусто. Наставник добавляет сюда ошибки из сессий: recall state seed-mistakes <json>.')
    )
  );

  // лайвкодинг: простой список, если задачи есть
  if (lc.tasks.length) {
    const st = { new: 'не начата', tried: 'есть попытка', solved: 'решена' };
    right.append(
      h(
        'section',
        { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, 'Задачи на код'), h('span', { class: 'meta' }, 'livecoding/')),
        h(
          'div',
          { class: 'list' },
          lc.tasks.map((t) =>
            h('div', { class: 'list-item stack-sm' }, h('div', { class: 'spread' }, h('span', null, t.title), h('span', { class: `badge ${t.status === 'solved' ? 'good' : t.status === 'tried' ? 'warn' : ''}` }, st[t.status])), cmdLine(t.command, api))
          )
        )
      )
    );
  }
}

RecallApp.register({
  id: 'progress',
  title: 'Прогресс',
  order: 70,
  mount: (el) =>
    simpleTab(
      el,
      async () => {
        const [p, g, lc, rd] = await Promise.all([api.get('/api/progress'), api.get('/api/growth'), api.get('/api/livecoding'), api.get('/api/readiness').catch(() => null)]);
        return { p, g, lc, rd };
      },
      renderProgress,
      { keepOnOwn: false }
    ),
});

// ── старт: внешние модули ────────────────────────────────
async function boot() {
  connect();
  refreshBrand();
  try {
    api.meta = await api.get('/api/meta');
  } catch {
    api.meta = { modules: [] };
  }
  const orders = { graph: 30, schema: 40 };
  await Promise.all(
    (api.meta.modules || []).map((m) =>
      import(`/modules/${m}/index.js`)
        .then((mod) => {
          // модуль может сам вызвать RecallApp.register или экспортировать default
          const def = mod && mod.default;
          if (def && def.id && typeof def.mount === 'function' && !modules.has(def.id)) RecallApp.register({ order: orders[def.id] ?? 50, ...def });
          const reg = modules.get(m);
          if (reg && orders[m] != null && reg.order === 50) reg.order = orders[m];
        })
        .catch((e) => console.error(`[recall] модуль ${m} не загрузился:`, e))
    )
  );
  modulesLoaded = true;
  renderTabs();
  // «Сегодня» строит кнопки тренажёров и узлов по api.meta: первый рендер был до загрузки meta
  if (current.id !== parseHash().id || current.id === 'today') route();
}

route();
boot();
