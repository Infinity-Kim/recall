// Тренажёры estimate (оценка на салфетке), scenario (ситуация по шагам), order (порядок шагов).
import { h, clear, md } from '/lib/ui.js';
import { fmtNum } from './lib.js';
import { fill } from './svg.js';
import { scenarioReview } from './view.mjs';

const INPUT_TITLES = {
  dau: 'DAU, пользователей в день',
  mau: 'MAU, пользователей в месяц',
  peak_factor: 'Пиковый коэффициент',
  cache_hit_ratio: 'Hit-ratio кэша',
  service_rps_per_instance: 'RPS на экземпляр сервиса',
  requests_per_day: 'Запросов в день',
  input_tokens: 'Токенов на входе',
  output_tokens: 'Токенов на выходе',
  price_input: 'Цена входа за 1 млн токенов',
  price_output: 'Цена выхода за 1 млн токенов',
  price_cache_read: 'Цена чтения кэша за 1 млн токенов',
  cached_share: 'Доля входа из кэша',
  agent_calls: 'Вызовов агентов в день',
  base_general: 'База агента общего типа, токенов',
  base_thin: 'База тонкого агента, токенов',
  day_total: 'Всего токенов за день',
  eps: 'Событий в секунду',
  bytes: 'Размер записи, байт',
  compression: 'Сжатие, раз',
  days: 'Дней',
  partition_mb_s: 'Пропускная способность партиции, МБ/с',
  items: 'Объектов',
  item_kb: 'Размер объекта, КБ',
  hot_share: 'Доля горячих',
  node_gb: 'Память узла, ГБ',
  node_tb: 'Диск узла, ТБ',
  rps: 'RPS',
  peak_rps: 'RPS в пик',
  online_share: 'Доля онлайн в пик',
  msgs_per_user: 'Сообщений на пользователя в день',
  conns_per_server: 'Соединений на сервер',
  opens_per_user: 'Открытий на пользователя в день',
  posters_share: 'Доля публикующих',
  cpu_ms: 'CPU на запрос, мс',
  cores: 'Ядер на машину',
  target_util: 'Целевая загрузка CPU',
  spare: 'Запасных машин',
  slo: 'SLO, %',
  deps: 'Зависимостей',
  orders_per_day: 'Заказов в день',
  row_kb: 'Размер строки, КБ',
  index_overhead: 'Добавка индексов',
  copies: 'Копий данных',
  links_per_month: 'Ссылок в месяц',
  read_write: 'Чтений на 1 запись',
  years: 'Лет хранения',
};

function inputTitle(k) {
  return INPUT_TITLES[k] || k.replace(/_/g, ' ');
}

// value / answer -> «больше ответа в 1,43 раза» или «меньше ответа в 12 раз»
function missText(ratio) {
  if (!ratio) return '';
  const raw = ratio >= 1 ? ratio : 1 / ratio;
  const k = raw >= 10 ? Math.round(raw) : Math.round(raw * 10) / 10;
  const n = k % 100;
  const word = !Number.isInteger(k) || (n % 10 >= 2 && n % 10 <= 4 && (n < 12 || n > 14)) ? 'раза' : 'раз';
  return `: ${ratio >= 1 ? 'больше' : 'меньше'} ответа в ${fmtNum(k, 1)} ${word}`;
}

function scoreLine(score, text) {
  const cls = score >= 80 ? 'good' : score >= 50 ? 'warn' : 'bad';
  return h('div', { class: `qz-score ${cls}` }, h('span', { class: 'num' }, `${score} %`), h('span', null, text));
}

async function save(ctx, trainer, result, submission) {
  try {
    const r = await ctx.api.post('/api/attempts', { trainer_id: trainer.id, score: result.score, submission, ...summary(result) });
    ctx.saved && ctx.saved(r);
    return r;
  } catch (e) {
    ctx.api.toast && ctx.api.toast(`Не сохранил попытку: ${e.message}`);
    return null;
  }
}

function summary(result) {
  return { type: result.type, correct: result.correct ?? result.lis, total: result.total };
}

function briefPanel(trainer, extra) {
  return h('div', { class: 'panel qz-brief' }, trainer.brief ? h('p', null, trainer.brief) : null, extra || null);
}

function debriefPanel(trainer) {
  return trainer.debrief ? h('div', { class: 'panel' }, h('h3', null, 'Разбор'), md(trainer.debrief)) : null;
}

// ── estimate ──
export function mountEstimate(el, trainer, ctx) {
  const { G } = ctx;
  const qs = trainer.questions || [];
  const inputs = qs.map(() => h('input', { type: 'text', inputmode: 'decimal', class: 'qz-in', placeholder: 'число', autocomplete: 'off' }));
  const rows = qs.map(() => h('div', { class: 'qz-fb' }));
  const resultBox = h('div', { class: 'stack' });
  const btn = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => run() }, 'Проверить');
  const again = h('button', { class: 'btn', type: 'button', hidden: true, onclick: () => reset() }, 'Ещё раз');
  const inp = trainer.inputs || {};
  const dl = Object.keys(inp).length ? h('dl', { class: 'kv qz-inputs' }, ...Object.entries(inp).flatMap(([k, v]) => [h('dt', null, inputTitle(k)), h('dd', { class: 'num' }, typeof v === 'number' ? fmtNum(v, 3) : String(v))])) : null;
  el.append(h('div', { class: 'qz' },
    briefPanel(trainer, dl ? h('div', null, h('h3', { class: 'qz-sub' }, 'Исходные данные'), dl) : null),
    h('div', { class: 'panel stack' },
      h('p', { class: 'faint small' }, 'Можно писать «10 500», «10k», «1,5 млн». Засчитывается ответ в пределах допуска.'),
      ...qs.map((q, i) => h('div', { class: 'qz-q' },
        h('label', { class: 'qz-ask', for: `qz-${i}` }, h('span', { class: 'qz-n num' }, String(i + 1)), q.ask),
        h('div', { class: 'row' }, Object.assign(inputs[i], { id: `qz-${i}` }), h('span', { class: 'faint small' }, q.unit || '')),
        rows[i])),
      h('div', { class: 'row' }, btn, again)),
    resultBox));
  inputs.forEach((x, i) => x.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') (inputs[i + 1] || btn).focus();
  }));

  async function run() {
    const res = G.gradeEstimate(trainer, inputs.map((x) => x.value));
    res.items.forEach((it, i) => {
      inputs[i].classList.toggle('ok', it.ok);
      inputs[i].classList.toggle('bad', !it.ok);
      inputs[i].disabled = true;
      fill(rows[i], 
        h('div', { class: `qz-verdict ${it.ok ? 'ok' : 'bad'}` },
          it.ok ? 'Верно' : it.empty ? 'Нет ответа' : `Мимо${missText(it.ratio)}`,
          h('span', { class: 'faint' }, ` · ответ ≈ ${fmtNum(it.answer, 2)} ${it.unit}, допуск ±${Math.round(it.tolerance * 100)} %`)),
        it.explain ? h('p', { class: 'small muted' }, it.explain) : null);
    });
    btn.hidden = true;
    again.hidden = false;
    fill(resultBox, scoreLine(res.score, `верно ${res.correct} из ${res.total}`), debriefPanel(trainer));
    await save(ctx, trainer, res, { answers: inputs.map((x) => x.value) });
  }
  function reset() {
    inputs.forEach((x) => { x.disabled = false; x.value = ''; x.classList.remove('ok', 'bad'); });
    rows.forEach((r) => clear(r));
    clear(resultBox);
    btn.hidden = false;
    again.hidden = true;
    inputs[0] && inputs[0].focus();
  }
  return { unmount() {} };
}

// ── scenario ──
export function mountScenario(el, trainer, ctx) {
  const { G } = ctx;
  const steps = trainer.steps || [];
  const st = { i: 0, picks: [] };
  const box = h('div', { class: 'stack' });
  el.append(h('div', { class: 'qz' }, briefPanel(trainer), box));

  function render() {
    clear(box);
    // пройденные шаги - свёрнуто; при ошибке рядом верный вариант и почему
    const review = scenarioReview(steps, st.picks);
    for (let k = 0; k < st.i && k < steps.length; k++) {
      const r = review[k];
      box.append(h('div', { class: `panel qz-done ${r.ok ? 'ok' : 'bad'}` },
        h('div', { class: 'faint small' }, `Шаг ${k + 1}`), h('div', null, r.situation),
        h('div', { class: 'small' }, r.ok ? '✓ ' : '✗ Твой ответ: ', r.picked ? r.picked.text : 'нет ответа'),
        !r.ok && r.picked && r.picked.why ? h('div', { class: 'small muted' }, r.picked.why) : null,
        ...r.right.map((o) => h('div', { class: 'qz-right-opt' },
          h('div', { class: 'small' }, '✓ Верно: ', o.text),
          o.why ? h('div', { class: 'small muted' }, o.why) : null))));
    }
    if (st.i >= steps.length) return finish();
    const step = steps[st.i];
    const picked = st.picks[st.i];
    const answered = picked != null;
    box.append(h('div', { class: 'panel stack' },
      h('div', { class: 'spread' }, h('span', { class: 'faint small' }, `Шаг ${st.i + 1} из ${steps.length}`)),
      h('h2', null, step.situation),
      h('div', { class: 'choice' }, ...step.options.map((o, j) => {
        const cls = answered ? (o.correct ? 'right' : j === picked ? 'wrong' : '') : '';
        return h('button', { type: 'button', class: cls, disabled: answered, onclick: () => pick(j) },
          h('span', { class: 'key' }, String(j + 1)),
          h('span', { class: 'stack-sm' }, h('span', null, o.text), answered && (o.correct || j === picked) && o.why ? h('span', { class: 'small muted' }, o.why) : null));
      })),
      answered ? h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { st.i += 1; render(); } }, st.i + 1 < steps.length ? 'Дальше' : 'Итог')) : null));
  }
  function pick(j) {
    if (st.picks[st.i] != null) return;
    st.picks[st.i] = j;
    render();
  }
  async function finish() {
    const res = G.gradeScenario(trainer, st.picks);
    fill(box, box.childNodes.length ? [...box.childNodes] : null, scoreLine(res.score, `верных решений ${res.correct} из ${res.total}`), debriefPanel(trainer),
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => { st.i = 0; st.picks = []; render(); } }, 'Пройти ещё раз')));
    await save(ctx, trainer, res, { picks: st.picks });
  }
  const onKey = (e) => {
    if (e.target.closest && e.target.closest('input, textarea')) return;
    const n = Number(e.key);
    if (st.i < steps.length && n >= 1 && n <= (steps[st.i].options || []).length) pick(n - 1);
  };
  document.addEventListener('keydown', onKey);
  render();
  return { unmount() { document.removeEventListener('keydown', onKey); } };
}

// ── order ──
export function mountOrder(el, trainer, ctx) {
  const { G } = ctx;
  const items = trainer.items || [];
  let seed = 1;
  const st = { order: G.shuffledOrder(items.length, `${trainer.id}:${seed}`), res: null };
  const list = h('ol', { class: 'qz-order' });
  const resultBox = h('div', { class: 'stack' });
  const btn = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => run() }, 'Проверить');
  el.append(h('div', { class: 'qz' }, briefPanel(trainer),
    h('div', { class: 'panel stack' },
      h('p', { class: 'faint small' }, 'Перетаскивай строки или двигай стрелками. Сверху - первый шаг.'),
      list, h('div', { class: 'row' }, btn)),
    resultBox));

  let dragFrom = null;
  function render() {
    const res = st.res;
    fill(list, ...st.order.map((idx, pos) => {
      const ok = res ? idx === pos : null;
      const li = h('li', { class: `qz-item ${ok === true ? 'ok' : ok === false ? 'off' : ''}`, draggable: res ? 'false' : 'true', 'data-pos': pos },
        h('span', { class: 'qz-grip', 'aria-hidden': 'true' }, '⋮⋮'),
        h('span', { class: 'grow' }, items[idx]),
        res ? (ok ? h('span', { class: 'small qz-okmark' }, '✓') : h('span', { class: 'small faint' }, `место ${idx + 1}`)) : h('span', { class: 'qz-arrows' },
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: pos === 0, 'aria-label': 'Выше', onclick: () => move(pos, pos - 1) }, '↑'),
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: pos === st.order.length - 1, 'aria-label': 'Ниже', onclick: () => move(pos, pos + 1) }, '↓')));
      if (!res) {
        li.addEventListener('dragstart', (e) => { dragFrom = pos; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(pos)); li.classList.add('drag'); });
        li.addEventListener('dragend', () => li.classList.remove('drag'));
        li.addEventListener('dragover', (e) => { e.preventDefault(); li.classList.add('over'); });
        li.addEventListener('dragleave', () => li.classList.remove('over'));
        li.addEventListener('drop', (e) => { e.preventDefault(); li.classList.remove('over'); if (dragFrom != null) move(dragFrom, pos); dragFrom = null; });
      }
      return li;
    }));
  }
  function move(from, to) {
    if (to < 0 || to >= st.order.length || from === to) return;
    const [x] = st.order.splice(from, 1);
    st.order.splice(to, 0, x);
    render();
  }
  async function run() {
    st.res = G.gradeOrder(trainer, st.order);
    render();
    btn.hidden = true;
    fill(resultBox, 
      scoreLine(st.res.score, st.res.exact ? 'порядок верный' : `на своём месте ${st.res.in_place} из ${st.res.total}, в верном взаимном порядке ${st.res.lis}`),
      st.res.exact ? null : h('div', { class: 'panel' }, h('h3', null, 'Верный порядок'), h('ol', { class: 'qz-right' }, ...items.map((x) => h('li', null, x)))),
      trainer.explain ? h('div', { class: 'panel' }, h('h3', null, 'Почему так'), md(trainer.explain)) : null,
      debriefPanel(trainer),
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => { seed += 1; st.order = G.shuffledOrder(items.length, `${trainer.id}:${seed}`); st.res = null; btn.hidden = false; clear(resultBox); render(); } }, 'Перемешать и ещё раз')));
    await save(ctx, trainer, st.res, { order: st.order });
  }
  render();
  return { unmount() {} };
}
