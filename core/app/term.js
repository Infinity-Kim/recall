'use strict';
/**
 * Терминальный тренажёр: карточки FSRS, вопрос собеса, оценка нагрузки (estimate), сценарий (scenario).
 * Состояние общее с вебом и агентами: progress/recall.db.
 * Запуск: node recall-core/bin/recall.js train  или  node core/app/term.js --dir <обучалка>
 */
const readline = require('node:readline');
const { Recall, parseArgs } = require('./lib/state');

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = c(1);
const dim = c(2);
const green = c(32);
const red = c(31);
const cyan = c(36);
const yellow = c(33);

function dur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} мин`;
  const d = Math.round(ms / 86400000);
  if (d < 1) return `${Math.round(m / 60)} ч`;
  if (d < 31) return `${d} д`;
  return `${Math.round(d / 30)} мес`;
}

function clozeFront(front, reveal) {
  return front.replace(/\{\{c\d+::(.+?)(?:::(.+?))?\}\}/g, (_, ans, hint) => (reveal ? bold(cyan(ans)) : hint ? `[${hint}]` : '____'));
}

/** Разбор числа с суффиксами: 12k, 1.5m, 12 000, 12000rps. */
function parseNumber(s) {
  const m = /^\s*([-+]?[\d\s.,]+)\s*(k|к|тыс|m|м|млн|g|млрд)?/i.exec(String(s));
  if (!m) return NaN;
  let v = Number(m[1].replace(/\s/g, '').replace(',', '.'));
  const suf = (m[2] || '').toLowerCase();
  if (suf === 'k' || suf === 'к' || suf === 'тыс') v *= 1e3;
  else if (suf === 'm' || suf === 'м' || suf === 'млн') v *= 1e6;
  else if (suf === 'g' || suf === 'млрд') v *= 1e9;
  return v;
}

/** Попадание в допуск: |x - a| <= tol * a. */
function withinTolerance(x, answer, tolerance = 0.3) {
  if (!Number.isFinite(x)) return false;
  if (answer === 0) return Math.abs(x) <= tolerance;
  return Math.abs(x - answer) <= Math.abs(answer) * tolerance;
}

async function cardsSession(r, rl, out) {
  const d = r.due({ limit: 20 });
  if (!d.cards.length) {
    out(dim('Карточек к повторению нет.'));
    return;
  }
  out(dim(`${d.due_count} к повторению, ${d.new_count} новых. Пустой ввод - показать ответ, q - выйти.`));
  let n = 0;
  for (const card of d.cards) {
    out('');
    out(dim(`[${++n}/${d.cards.length}] ${card.node_title || card.node || ''}`));
    let suggest = null;
    if (card.type === 'choice') {
      out(bold(card.front));
      card.choices.forEach((ch, i) => out(`  ${i + 1}. ${ch}`));
      const a = (await rl.question('Ответ (номер): ')).trim();
      if (a === 'q') return;
      const ok = Number(a) - 1 === card.answer;
      out(ok ? green('Верно.') : red(`Неверно. Правильно: ${card.answer + 1}. ${card.choices[card.answer]}`));
      if (card.explain) out(dim(card.explain));
      suggest = ok ? 3 : 1;
    } else {
      out(bold(card.type === 'cloze' ? clozeFront(card.front, false) : card.front));
      const a = (await rl.question(dim('> ')));
      if (a.trim() === 'q') return;
      if (card.type === 'cloze') out(clozeFront(card.front, true));
      if (card.back) out(cyan(card.back));
    }
    const iv = card.intervals || {};
    out(dim(`1 не вспомнил (${dur(iv[1])})  2 трудно (${dur(iv[2])})  3 вспомнил (${dur(iv[3])})  4 легко (${dur(iv[4])})`));
    let g;
    for (;;) {
      const a = (await rl.question(`Оценка 1-4${suggest ? ` [${suggest}]` : ''}: `)).trim();
      if (a === 'q') return;
      g = a === '' && suggest ? suggest : Number(a);
      if ([1, 2, 3, 4].includes(g)) break;
    }
    const res = r.review(card.id, g);
    out(dim(`Следующий показ: ${res.due.slice(0, 10)}`));
  }
  out(green(`Сессия закончена: ${n} карточек.`));
}

async function interviewOne(r, rl, out) {
  const q = r.interviewNext({ limit: 1 }).questions[0];
  if (!q) {
    out(dim('Банк вопросов пуст.'));
    return;
  }
  out('');
  out(dim(`${q.level || ''} · ${q.node || ''} · встречался ${q.freq ?? '?'} раз`));
  out(bold(q.question));
  out(dim('Ответь как на собесе. Пустая строка - закончить ответ.'));
  const lines = [];
  for (;;) {
    const l = await rl.question('');
    if (!l.trim()) break;
    lines.push(l);
  }
  if (q.answer_outline?.length) {
    out(yellow('План сильного ответа:'));
    q.answer_outline.forEach((x, i) => out(`  ${i + 1}. ${x}`));
  }
  if (q.red_flags?.length) {
    out(red('Red flags:'));
    q.red_flags.forEach((x) => out(`  - ${x}`));
  }
  if (q.followups?.length) {
    out(dim('Что спросят дальше:'));
    q.followups.forEach((x) => out(dim(`  - ${x}`)));
  }
  let g;
  for (;;) {
    g = Number((await rl.question('Самооценка 1 не ответил, 2 частично, 3 ответил, 4 уверенно: ')).trim());
    if ([1, 2, 3, 4].includes(g)) break;
  }
  r.interviewGrade(q.id, g, null, lines.join('\n') || null);
  out(green('Записано.') + dim(` Разбор с наставником: /mock-interview ${q.id} (Claude Code) или $mock-interview ${q.id} (Codex)`));
}

function pickTrainer(r, type) {
  const list = r.content.trainers().list.filter((t) => t.type === type);
  if (!list.length) return null;
  const best = r.trainerBest();
  return [...list].sort((a, b) => (best.get(a.id) ?? -1) - (best.get(b.id) ?? -1))[0];
}

async function estimateRun(r, rl, out) {
  const t = pickTrainer(r, 'estimate');
  if (!t) return out(dim('Тренажёров оценки нагрузки нет.'));
  out('');
  out(bold(t.title));
  if (t.brief) out(t.brief);
  if (t.inputs) out(dim(Object.entries(t.inputs).map(([k, v]) => `${k}=${v}`).join('  ')));
  let ok = 0;
  const answers = [];
  for (const q of t.questions || []) {
    const a = await rl.question(`${q.ask}${q.unit ? ` (${q.unit})` : ''}: `);
    if (a.trim() === 'q') return;
    const x = parseNumber(a);
    const hit = withinTolerance(x, q.answer, q.tolerance ?? 0.3);
    answers.push({ ask: q.ask, value: x, ok: hit });
    if (hit) ok += 1;
    out(hit ? green(`Попал: эталон ${q.answer} ${q.unit || ''}`) : red(`Мимо: эталон ${q.answer} ${q.unit || ''}`));
    if (q.explain) out(dim(q.explain));
  }
  const score = t.questions?.length ? ok / t.questions.length : 0;
  r.attemptAdd(t.id, { score, submission: { answers }, source: 'term' });
  out(green(`Итог: ${ok} из ${t.questions?.length || 0}.`));
  if (t.debrief) out(dim(t.debrief));
}

async function scenarioRun(r, rl, out) {
  const t = pickTrainer(r, 'scenario');
  if (!t) return out(dim('Тренажёров-сценариев нет.'));
  out('');
  out(bold(t.title));
  if (t.brief) out(t.brief);
  let ok = 0;
  const picks = [];
  for (const step of t.steps || []) {
    out('');
    out(step.situation);
    step.options.forEach((o, i) => out(`  ${i + 1}. ${o.text}`));
    let i;
    for (;;) {
      const a = (await rl.question('Выбор: ')).trim();
      if (a === 'q') return;
      i = Number(a) - 1;
      if (i >= 0 && i < step.options.length) break;
    }
    const o = step.options[i];
    picks.push(i);
    if (o.correct) ok += 1;
    out(o.correct ? green('Да.') : red('Нет.'));
    if (o.why) out(dim(o.why));
    if (!o.correct) {
      const right = step.options.find((x) => x.correct);
      if (right) out(dim(`Лучше: ${right.text}${right.why ? ` - ${right.why}` : ''}`));
    }
  }
  const score = t.steps?.length ? ok / t.steps.length : 0;
  r.attemptAdd(t.id, { score, submission: { picks }, source: 'term' });
  out(green(`Итог: ${ok} из ${t.steps?.length || 0}.`));
  if (t.debrief) out(dim(t.debrief));
}

function summary(r, out) {
  const t = r.today();
  out(bold(`День ${t.day} из ${t.total}${t.title ? ` - ${t.title}` : ''}`));
  if (t.goal) out(t.goal);
  let at = 0;
  for (const b of t.plan.blocks) {
    const hm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
    out(`  ${dim(hm(at))}  ${b.title}${dim(` (${b.minutes} мин)`)}`);
    at += b.minutes || 0;
  }
  out(dim(`Повторений ${t.review.due}, новых ${t.review.new}. Воронка: ${t.funnel.next_step}`));
  if (t.growth.items.length) {
    out(yellow('Доказательства роста:'));
    t.growth.items.forEach((i) => out(`  - ${i.text}`));
  }
}

/** Очередь строк поверх readline: строки из пайпа не теряются, после конца ввода question бросает ERR_USE_AFTER_CLOSE. */
function lineReader(input, output) {
  const rl = readline.createInterface({ input, terminal: false });
  const lines = [];
  const waiters = [];
  let closed = false;
  rl.on('line', (l) => (waiters.length ? waiters.shift().resolve(l) : lines.push(l)));
  rl.on('close', () => {
    closed = true;
    while (waiters.length) {
      const e = new Error('ввод закрыт');
      e.code = 'ERR_USE_AFTER_CLOSE';
      waiters.shift().reject(e);
    }
  });
  return {
    question(prompt) {
      if (prompt) output.write(prompt);
      if (lines.length) return Promise.resolve(lines.shift());
      if (closed) {
        const e = new Error('ввод закрыт');
        e.code = 'ERR_USE_AFTER_CLOSE';
        return Promise.reject(e);
      }
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
    close: () => rl.close(),
  };
}

/**
 * @param {{dir: string, input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream, now?: () => Date}} opts
 */
async function run({ dir, input = process.stdin, output = process.stdout, now } = {}) {
  const r = new Recall(dir || process.cwd(), { now });
  const rl = lineReader(input, output);
  const out = (s = '') => output.write(s + '\n');
  try {
    summary(r, out);
    for (;;) {
      out('');
      out(`${cyan('1')} карточки  ${cyan('2')} вопрос собеса  ${cyan('3')} оценка нагрузки  ${cyan('4')} сценарий  ${cyan('5')} план дня  ${cyan('q')} выход`);
      let choice;
      try {
        choice = (await rl.question('> ')).trim();
      } catch {
        break; // ввод закрыт
      }
      if (choice === 'q' || choice === 'й') break;
      try {
        if (choice === '1') await cardsSession(r, rl, out);
        else if (choice === '2') await interviewOne(r, rl, out);
        else if (choice === '3') await estimateRun(r, rl, out);
        else if (choice === '4') await scenarioRun(r, rl, out);
        else if (choice === '5') summary(r, out);
      } catch (e) {
        if (e && e.code === 'ERR_USE_AFTER_CLOSE') break;
        out(red(e.message));
      }
    }
  } finally {
    rl.close();
    r.close();
  }
}

module.exports = { run, parseNumber, withinTolerance };

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  run({ dir: a.dir || process.cwd() }).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
