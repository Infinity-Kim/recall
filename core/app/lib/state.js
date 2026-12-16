'use strict';
/**
 * Слой состояния обучалки: один на агентов (CLI) и веб (API).
 * CLI: node recall-core/bin/recall.js state <команда> ...  -> JSON в stdout.
 */
const fs = require('node:fs');
const path = require('node:path');
const { openDb, tx } = require('./db');
const { Content } = require('./content');
const fsrs = require('./fsrs');
const { computeMastery, MASTERED, normScore } = require('./mastery');
const { computeReadiness } = require('./readiness');
const { writeJsonAtomic, readJsonSafe, localDate, startOfLocalDay, parseJsonArg, DAY_MS } = require('./util');

const PLAN_DAYS = 30;
const DAY_MINUTES = 180;
const NEW_CARDS_PER_DAY = 20;
const DEFAULT_DAILY_APPLICATIONS = 5;

const STAGES = Object.freeze(['found', 'applied', 'hr', 'tech', 'final', 'offer', 'rejected']);
const STAGE_TITLES = Object.freeze({
  found: 'Найдено',
  applied: 'Отклик',
  hr: 'HR',
  tech: 'Тех',
  final: 'Финал',
  offer: 'Оффер',
  rejected: 'Отказ',
});
const CARD_TYPES = new Set(['qa', 'choice', 'cloze']);
const STATUS_TITLES = Object.freeze({ locked: 'закрыт', available: 'доступен', learning: 'в работе', mastered: 'освоен' });

class UserError extends Error {}

const json = (v) => (v == null ? null : JSON.stringify(v));
const unjson = (s) => {
  if (s == null) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

function stageIndex(s) {
  return STAGES.indexOf(s);
}

class Recall {
  /**
   * @param {string} dir - корень обучалки
   * @param {{now?: () => Date, db?: object}} [opts]
   */
  constructor(dir, opts = {}) {
    this.dir = path.resolve(dir);
    this.content = new Content(this.dir);
    this.db = opts.db || openDb(this.dir);
    this._now = opts.now || (() => new Date());
  }

  now() {
    return this._now();
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }

  // ── снимок состояния ────────────────────────────────────
  cardStates() {
    const m = new Map();
    for (const r of this.db.prepare('SELECT * FROM card_state').all()) m.set(r.card_id, r);
    return m;
  }

  trainerBest() {
    const m = new Map();
    for (const r of this.db.prepare('SELECT trainer_id, MAX(score) AS best, COUNT(*) AS n FROM trainer_attempts GROUP BY trainer_id').all()) {
      m.set(r.trainer_id, r.best);
    }
    return m;
  }

  snapshot() {
    const now = this.now();
    const { graph, errors: gErr, source } = this.content.graph();
    const cards = this.content.cards();
    const trainers = this.content.trainers();
    const competencies = this.content.competencies();
    const cardStates = this.cardStates();
    const trainerBest = this.trainerBest();
    const mastery = computeMastery({ graph, cards: cards.list, cardStates, competencies, trainers: trainers.list, trainerBest, now });
    const sectionOrder = new Map(graph.sections.map((s, i) => [s.id, s.order ?? i]));
    return {
      now, graph, graphSource: source, cards, trainers, competencies, cardStates, trainerBest, mastery, sectionOrder,
      errors: [...gErr, ...cards.errors, ...trainers.errors, ...(mastery.errors || [])],
    };
  }

  nodeSortKey(snap, n) {
    const firstDay = Array.isArray(n.days) && n.days.length ? Math.min(...n.days) : 999;
    return [n.turn ?? 9, firstDay, snap.sectionOrder.get(n.section) ?? 99];
  }

  sortNodes(snap, nodes) {
    return [...nodes].sort((a, b) => {
      const ka = this.nodeSortKey(snap, a);
      const kb = this.nodeSortKey(snap, b);
      for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
      return 0;
    });
  }

  // ── план и день ─────────────────────────────────────────
  planStart() {
    const cur = this.content.curriculum().value || {};
    const profile = this.content.progress('profile', {}) || {};
    const cand = cur.start_date || profile.started;
    if (cand && !Number.isNaN(Date.parse(cand))) return { date: startOfLocalDay(new Date(cand)), source: cur.start_date ? 'curriculum.start_date' : 'profile.started' };
    const first = this.db
      .prepare(`SELECT MIN(ts) AS ts FROM (SELECT MIN(ts) AS ts FROM review_log UNION ALL SELECT MIN(ts) FROM events UNION ALL SELECT MIN(ts) FROM trainer_attempts UNION ALL SELECT MIN(ts) FROM interview_attempts)`)
      .get();
    if (first && first.ts) return { date: startOfLocalDay(new Date(first.ts)), source: 'первая активность' };
    return { date: startOfLocalDay(this.now()), source: 'сегодня' };
  }

  dayInfo() {
    const cur = this.content.curriculum().value || {};
    const total = Number(cur.days_total) || (Array.isArray(cur.days) && cur.days.length ? Math.max(PLAN_DAYS, cur.days.length) : PLAN_DAYS);
    const start = this.planStart();
    const today = startOfLocalDay(this.now());
    const raw = Math.round((today - start.date) / DAY_MS) + 1;
    const day = Math.max(1, Math.min(total, raw));
    const goal = new Date(start.date.getTime() + (total - 1) * DAY_MS);
    return {
      day,
      total,
      overdue_days: Math.max(0, raw - total),
      start_date: localDate(start.date),
      start_source: start.source,
      goal_date: localDate(goal),
      days_left: Math.max(0, total - raw + 1),
      date: localDate(this.now()),
    };
  }

  /** День плана: из progress/plan_overrides.json (полная замена дня), иначе из curriculum. */
  curriculumDay(day) {
    const o = this.planOverrides();
    const od = o.value && o.value.days[String(day)];
    if (od) return od;
    return this.curriculumOnlyDay(day);
  }

  curriculumOnlyDay(day) {
    const cur = this.content.curriculum().value || {};
    if (!Array.isArray(cur.days)) return null;
    return cur.days.find((d) => Number(d.day) === day) || cur.days[day - 1] || null;
  }

  planOverridesFile() {
    return path.join(this.dir, 'progress', 'plan_overrides.json');
  }

  /**
   * progress/plan_overrides.json: {version:1, days:{"<n>": день как в curriculum}, log:[{ts, day, action, reason}]}.
   * strict - битый файл даёт UserError (команды plan), иначе {error} и план из curriculum.
   */
  planOverrides({ strict = false } = {}) {
    const file = this.planOverridesFile();
    const r = readJsonSafe(file, null);
    let error = r.error || null;
    const v = r.value;
    if (!error && v != null && (typeof v !== 'object' || Array.isArray(v) || (v.days != null && (typeof v.days !== 'object' || Array.isArray(v.days))) || (v.log != null && !Array.isArray(v.log)))) {
      error = 'ожидался {"version":1,"days":{"<n>":{...}},"log":[...]}';
    }
    if (!error && v && v.days) {
      const bad = Object.entries(v.days).find(([k, d]) => !/^[1-9]\d*$/.test(k) || !d || typeof d !== 'object' || Array.isArray(d));
      if (bad) error = `days["${bad[0]}"]: ключ - номер дня, значение - объект дня`;
    }
    if (error) {
      if (strict) throw new UserError(`progress/plan_overrides.json: не разобрать, файл не изменён (${error})`);
      return { value: null, error: `progress/plan_overrides.json: не разобрать, план дня взят из curriculum (${error})` };
    }
    if (v == null) return { value: null, missing: true };
    return { value: { ...v, version: v.version ?? 1, days: v.days || {}, log: v.log || [] } };
  }

  /** Причина перестройки дня: последняя запись set в log для дня. */
  planOverrideInfo(day, o = this.planOverrides()) {
    const d = o.value && o.value.days[String(day)];
    if (!d) return null;
    const last = [...o.value.log].reverse().find((e) => e && Number(e.day) === day && (e.action || 'set') === 'set');
    return { reason: (last && last.reason) || d.reason || null, ts: (last && last.ts) || null };
  }

  planDayArg(n) {
    const day = Number(n);
    if (!Number.isInteger(day) || day < 1) throw new UserError('номер дня - целое число от 1');
    return day;
  }

  planGet(n) {
    const day = this.planDayArg(n);
    const o = this.planOverrides({ strict: true });
    const od = o.value && o.value.days[String(day)];
    if (od) return { day, source: 'plan_overrides', override: this.planOverrideInfo(day, o), plan: od };
    const cd = this.curriculumOnlyDay(day);
    return { day, source: cd ? 'curriculum' : null, override: null, plan: cd };
  }

  planSet(n, dayObj, reason) {
    const day = this.planDayArg(n);
    if (!dayObj || typeof dayObj !== 'object' || Array.isArray(dayObj)) throw new UserError('день - JSON-объект как в curriculum: {"title":"...","nodes":[...],"blocks":[...]}');
    if (dayObj.day != null && Number(dayObj.day) !== day) throw new UserError(`в JSON day = ${dayObj.day}, а в команде ${day}`);
    if (dayObj.nodes != null && !(Array.isArray(dayObj.nodes) && dayObj.nodes.every((x) => typeof x === 'string'))) throw new UserError('nodes - массив id узлов');
    if (dayObj.blocks != null && !(Array.isArray(dayObj.blocks) && dayObj.blocks.every((b) => b && typeof b === 'object' && !Array.isArray(b)))) throw new UserError('blocks - массив объектов {kind,title,minutes,...}');
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (!why) throw new UserError('нужна причина: --reason "..."');
    const o = this.planOverrides({ strict: true });
    const data = o.value || { version: 1, days: {}, log: [] };
    const plan = { ...dayObj, day };
    const ts = this.now().toISOString();
    const out = { ...data, days: { ...data.days, [String(day)]: plan }, log: [...data.log, { ts, day, action: 'set', reason: why }] };
    writeJsonAtomic(this.planOverridesFile(), out);
    this.event('plan.override', { day, action: 'set', reason: why });
    return { day, source: 'plan_overrides', override: { reason: why, ts }, plan };
  }

  planReset(n, reason) {
    const day = this.planDayArg(n);
    const o = this.planOverrides({ strict: true });
    if (!o.value || !o.value.days[String(day)]) return { day, removed: false, source: this.curriculumOnlyDay(day) ? 'curriculum' : null };
    const days = { ...o.value.days };
    delete days[String(day)];
    const why = typeof reason === 'string' && reason.trim() ? reason.trim() : 'возврат к curriculum';
    writeJsonAtomic(this.planOverridesFile(), { ...o.value, days, log: [...o.value.log, { ts: this.now().toISOString(), day, action: 'reset', reason: why }] });
    this.event('plan.override', { day, action: 'reset', reason: why });
    return { day, removed: true, source: this.curriculumOnlyDay(day) ? 'curriculum' : null };
  }

  /** Готовность к собесу и шанс оффера по learning/readiness.json (нет файла - веса из interview_freq). */
  readiness(snap = this.snapshot()) {
    const file = path.join(this.dir, 'learning', 'readiness.json');
    const r = readJsonSafe(file, null);
    const warnings = [];
    let config = null;
    if (r.error) warnings.push(`learning/readiness.json: не разобрать JSON, веса из interview_freq (${r.error})`);
    else if (r.value != null && (typeof r.value !== 'object' || Array.isArray(r.value))) warnings.push('learning/readiness.json: ожидался объект, веса из interview_freq');
    else config = r.value;
    const res = computeReadiness({ graph: snap.graph, mastery: snap.mastery, config, source: config ? 'learning/readiness.json' : null });
    res.warnings = [...warnings, ...res.warnings];
    return res;
  }

  todayNodes(snap, day, curDay) {
    const byId = new Map(snap.graph.nodes.map((n) => [n.id, n]));
    let ids = curDay && Array.isArray(curDay.nodes) ? curDay.nodes : null;
    let nodes = ids
      ? ids.map((id) => byId.get(id)).filter(Boolean)
      : snap.graph.nodes.filter((n) => Array.isArray(n.days) && n.days.map(Number).includes(day));
    return this.sortNodes(snap, nodes);
  }

  nodeBrief(snap, n) {
    if (!n) return null;
    const m = snap.mastery.get(n.id) || {};
    return {
      id: n.id,
      title: n.title,
      section: n.section,
      turn: n.turn,
      skill: n.skill || null,
      summary: n.summary || null,
      est_minutes: n.est_minutes || null,
      interview_freq: n.interview_freq ?? null,
      status: m.status,
      mastery: m.mastery,
    };
  }

  trainerBrief(snap, t) {
    if (!t) return null;
    const best = snap.trainerBest.get(t.id);
    return { id: t.id, type: t.type, title: t.title, nodes: t.nodes || [], turn: t.turn ?? null, best: best == null ? null : normScore(best) };
  }

  pickTrainer(snap, todayIds, curDay) {
    const all = snap.trainers.list;
    if (curDay && curDay.trainer) {
      const t = all.find((x) => x.id === curDay.trainer);
      if (t) return t;
    }
    const score = (t) => {
      const best = normScore(snap.trainerBest.get(t.id));
      const nodes = t.nodes || [];
      const locked = nodes.some((id) => snap.mastery.get(id)?.status === 'locked');
      const hitsToday = nodes.some((id) => todayIds.has(id));
      if (best != null && best >= MASTERED) return null;
      return [hitsToday ? 0 : 1, locked ? 1 : 0, best == null ? 0 : 1, t.turn ?? 9, best ?? 0];
    };
    const ranked = all
      .map((t) => ({ t, k: score(t) }))
      .filter((x) => x.k)
      .sort((a, b) => {
        for (let i = 0; i < a.k.length; i++) if (a.k[i] !== b.k[i]) return a.k[i] - b.k[i];
        return 0;
      });
    return ranked.length ? ranked[0].t : null;
  }

  nextLesson(snap, todayNodes) {
    const open = (n) => {
      const s = snap.mastery.get(n.id)?.status;
      return s === 'available' || s === 'learning';
    };
    const fromToday = todayNodes.find(open);
    if (fromToday) return fromToday;
    return this.sortNodes(snap, snap.graph.nodes.filter(open))[0] || null;
  }

  /** Сводка дня: план на 3 ч, повторения, урок, тренажёр, воронка. */
  today() {
    const snap = this.snapshot();
    const info = this.dayInfo();
    const overrides = this.planOverrides();
    const curDay = (overrides.value && overrides.value.days[String(info.day)]) || this.curriculumOnlyDay(info.day);
    const planOverride = this.planOverrideInfo(info.day, overrides);
    const todayNodes = this.todayNodes(snap, info.day, curDay);
    const todayIds = new Set(todayNodes.map((n) => n.id));
    const due = this.due({ limit: 10, snap, todayIds });
    const trainer = this.pickTrainer(snap, todayIds, curDay);
    const lesson = this.nextLesson(snap, todayNodes);
    const funnel = this.funnel();
    const interview = this.interviewNext({ limit: 2, nodes: todayIds });

    let blocks;
    if (curDay && Array.isArray(curDay.blocks) && curDay.blocks.length) {
      blocks = curDay.blocks.map((b) => ({
        kind: b.kind || 'other',
        title: b.title || '',
        minutes: Number(b.minutes ?? b.min ?? 0) || null,
        node: b.node || null,
        trainer: b.trainer || null,
        skill: b.skill || null,
        note: b.note || null,
      }));
    } else {
      blocks = this.defaultBlocks({ snap, todayNodes, due, trainer, lesson, funnel, interview });
    }
    const minutes = blocks.reduce((a, b) => a + (b.minutes || 0), 0);
    return {
      ...info,
      title: curDay?.title || null,
      goal: curDay?.goal || null,
      plan: { minutes, blocks },
      plan_source: planOverride ? 'plan_overrides' : curDay ? 'curriculum' : 'auto',
      plan_override: planOverride,
      nodes_today: todayNodes.map((n) => this.nodeBrief(snap, n)),
      review: { due: due.due_count, new: due.new_count, cards: due.cards.map(cardBriefForList) },
      next_lesson: this.nodeBrief(snap, lesson),
      trainer_of_day: this.trainerBrief(snap, trainer),
      interview: interview.questions.map((q) => ({ id: q.id, question: q.question, node: q.node, freq: q.freq })),
      funnel: {
        counts: funnel.counts,
        active: funnel.active,
        conversions: funnel.conversions,
        applied_today: funnel.applied_today,
        daily_target: funnel.daily_target,
        overdue: funnel.overdue,
        next_step: funnel.next_step,
      },
      progress: this.nodeStatusCounts(snap),
      livecoding: this.livecodingOfDay(snap, info.day, curDay, todayIds),
      growth: this.growth({ snap, limit: 6 }),
      warnings: overrides.error ? [...snap.errors, overrides.error] : snap.errors,
    };
  }

  defaultBlocks({ snap, todayNodes, due, trainer, lesson, funnel, interview }) {
    const blocks = [];
    const reviewN = due.due_count + Math.min(due.new_count, 10);
    blocks.push({
      kind: 'review',
      title: reviewN ? `Повторить карточки: ${due.due_count} к повторению, ${Math.min(due.new_count, 10)} новых` : 'Карточек к повторению нет - сразу к уроку',
      minutes: reviewN ? Math.min(30, Math.max(10, Math.ceil(reviewN * 0.6))) : 0,
    });
    const rest = [];
    if (trainer) rest.push({ kind: 'trainer', title: `Тренажёр: ${trainer.title}`, minutes: 35, trainer: trainer.id, node: (trainer.nodes || [])[0] || null });
    if (interview.questions.length) rest.push({ kind: 'interview', title: `Собес: ${interview.questions.length} вопроса вслух и разбор`, minutes: 20 });
    const applyLeft = Math.max(0, funnel.daily_target - funnel.applied_today);
    rest.push({
      kind: 'funnel',
      title: applyLeft ? `Воронка: ${plural(applyLeft, 'отклик', 'отклика', 'откликов')}${funnel.overdue.length ? `, просрочено шагов: ${funnel.overdue.length}` : ''}` : 'Воронка: цель по откликам на сегодня выполнена, разобрать ответы',
      minutes: 30,
    });
    const used = blocks[0].minutes + rest.reduce((a, b) => a + b.minutes, 0);
    let left = Math.max(30, DAY_MINUTES - used);
    const lessonNodes = todayNodes.filter((n) => snap.mastery.get(n.id)?.status !== 'mastered').slice(0, 3);
    if (!lessonNodes.length && lesson) lessonNodes.push(lesson);
    const lessonBlocks = [];
    for (let i = 0; i < lessonNodes.length; i++) {
      const n = lessonNodes[i];
      const share = i === lessonNodes.length - 1 ? left : Math.min(left, n.est_minutes || Math.round(left / (lessonNodes.length - i)));
      left -= share;
      lessonBlocks.push({ kind: 'lesson', title: `Урок: ${n.title}`, minutes: share, node: n.id, skill: n.skill || null });
    }
    if (!lessonBlocks.length) lessonBlocks.push({ kind: 'lesson', title: 'Свободная практика: доучить самый слабый узел', minutes: left });
    return [...blocks, ...lessonBlocks, ...rest].filter((b) => b.minutes > 0 || b.kind !== 'review');
  }

  nodeStatusCounts(snap) {
    const c = { locked: 0, available: 0, learning: 0, mastered: 0, total: 0 };
    for (const m of snap.mastery.values()) {
      c[m.status] += 1;
      c.total += 1;
    }
    return c;
  }

  // ── карточки ────────────────────────────────────────────
  /**
   * Очередь: просроченные повторения, затем новые карточки (лимит в день).
   * node - только карточки узла; extraNew - все новые карточки узла сверх дневного лимита,
   * в том числе закрытого узла: тему выбрали явно.
   */
  due({ limit = 50, snap, todayIds, node = null, extraNew = false } = {}) {
    snap = snap || this.snapshot();
    const now = snap.now;
    if (!todayIds) {
      const info = this.dayInfo();
      todayIds = new Set(this.todayNodes(snap, info.day, this.curriculumDay(info.day)).map((n) => n.id));
    }
    const dueCards = [];
    const newCards = [];
    node = node || null;
    extraNew = Boolean(extraNew) && Boolean(node);
    const nodeNew = [];
    for (const c of snap.cards.list) {
      if (node && c.node !== node) continue;
      const st = snap.cardStates.get(c.id);
      if (st && st.last_review) {
        if (st.due && Date.parse(st.due) <= now.getTime()) dueCards.push({ c, st });
      } else {
        if (node) nodeNew.push({ c, st: null });
        const status = c.node ? snap.mastery.get(c.node)?.status : 'available';
        if (status !== 'locked') newCards.push({ c, st: null });
      }
    }
    dueCards.sort((a, b) => Date.parse(a.st.due) - Date.parse(b.st.due));
    const nodeById = new Map(snap.graph.nodes.map((n) => [n.id, n]));
    const order = new Map(this.sortNodes(snap, snap.graph.nodes).map((n, i) => [n.id, i]));
    const prio = (c) => ((c.tags || []).includes('mistake') ? ((c.tags || []).includes('high') ? 0 : 1) : 2);
    newCards.sort((a, b) => {
      const pa = prio(a.c);
      const pb = prio(b.c);
      if (pa !== pb && (pa === 0 || pb === 0)) return pa - pb;
      const ta = todayIds.has(a.c.node) ? 0 : 1;
      const tb = todayIds.has(b.c.node) ? 0 : 1;
      if (ta !== tb) return ta - tb;
      return (order.get(a.c.node) ?? 1e6) - (order.get(b.c.node) ?? 1e6);
    });
    const dayStart = startOfLocalDay(now).toISOString();
    const newToday = this.db.prepare('SELECT COUNT(DISTINCT card_id) AS n FROM review_log WHERE state_before = 0 AND ts >= ?').get(dayStart).n;
    const newBudget = Math.max(0, NEW_CARDS_PER_DAY - newToday);
    const newAvail = extraNew ? nodeNew : newCards.slice(0, newBudget);
    const queue = [...dueCards, ...newAvail].slice(0, parseLimit(limit, 50));
    return {
      node,
      due_count: dueCards.length,
      new_count: newAvail.length,
      new_total: newCards.length,
      new_today: newToday,
      new_limit: NEW_CARDS_PER_DAY,
      // новые карточки узла, которых нет в очереди: их даёт extraNew
      new_extra: node ? nodeNew.length - newAvail.length : 0,
      cards: queue.map(({ c, st }) => ({
        ...publicCard(c),
        node_title: nodeById.get(c.node)?.title || null,
        state: st ? stateRow(st, now) : null,
        intervals: fsrs.preview(st || null, now),
      })),
    };
  }

  review(cardId, rating) {
    const { byId } = this.content.cards();
    if (!byId.has(cardId)) throw new UserError(`нет карточки ${cardId}`);
    const g = Number(rating);
    if (![1, 2, 3, 4].includes(g)) throw new UserError('оценка 1..4: 1 не вспомнил, 2 трудно, 3 вспомнил, 4 легко');
    const now = this.now();
    const card = tx(this.db, () => {
      const prev = this.db.prepare('SELECT * FROM card_state WHERE card_id = ?').get(cardId) || null;
      const { card, log } = fsrs.review(prev, g, now);
      this.db
        .prepare(
          `INSERT INTO card_state (card_id, due, stability, difficulty, reps, lapses, state, last_review)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(card_id) DO UPDATE SET due=excluded.due, stability=excluded.stability, difficulty=excluded.difficulty,
             reps=excluded.reps, lapses=excluded.lapses, state=excluded.state, last_review=excluded.last_review`
        )
        .run(cardId, card.due, card.stability, card.difficulty, card.reps, card.lapses, card.state, card.last_review);
      this.db
        .prepare(
          `INSERT INTO review_log (card_id, ts, rating, state_before, elapsed_days, scheduled_days, retrievability, stability, difficulty, due)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(cardId, now.toISOString(), g, log.state_before, log.elapsed_days, log.scheduled_days, log.retrievability, card.stability, card.difficulty, card.due);
      return card;
    });
    return { card_id: cardId, rating: g, ...stateRow({ card_id: cardId, ...card }, now) };
  }

  cardsList({ node } = {}) {
    const snap = this.snapshot();
    const list = snap.cards.list.filter((c) => !node || c.node === node);
    return {
      count: list.length,
      cards: list.map((c) => ({ ...publicCard(c), state: snap.cardStates.has(c.id) ? stateRow(snap.cardStates.get(c.id), snap.now) : null })),
      errors: snap.cards.errors,
    };
  }

  /** Добавить/обновить карточки в learning/cards/custom.json. */
  cardsAdd(input) {
    const arr = Array.isArray(input) ? input : input && Array.isArray(input.cards) ? input.cards : [input];
    const { byId } = this.content.cards();
    const file = path.join(this.dir, 'learning', 'cards', 'custom.json');
    const store = this.readCardsFile(file);
    const custom = store.cards;
    const idx = new Map(custom.map((c, i) => [c.id, i]));
    const graphIds = new Set(this.content.graph().graph.nodes.map((n) => n.id));
    const added = [];
    const updated = [];
    const errors = [];
    const warnings = [];
    for (const c of arr) {
      const err = validateCard(c);
      if (err) {
        errors.push({ id: c && c.id, error: err });
        continue;
      }
      const owner = byId.get(c.id);
      if (owner && owner._file !== 'custom.json') {
        errors.push({ id: c.id, error: `id уже занят в ${owner._file}` });
        continue;
      }
      if (c.node && graphIds.size && !graphIds.has(c.node)) warnings.push({ id: c.id, warning: `узла ${c.node} нет в графе` });
      const clean = { ...c, type: c.type || 'qa' };
      delete clean._file;
      if (idx.has(c.id)) {
        custom[idx.get(c.id)] = clean;
        updated.push(c.id);
      } else {
        idx.set(c.id, custom.length);
        custom.push(clean);
        added.push(c.id);
      }
    }
    if (added.length || updated.length) writeJsonAtomic(file, store.wrap(custom));
    if (added.length || updated.length) this.event('cards.add', { added, updated });
    return { file: path.relative(this.dir, file), added, updated, errors, warnings };
  }

  /** JSON-файл обучалки для дозаписи: битый - UserError с именем файла, ничего не пишем. */
  readJsonForWrite(file, fallback) {
    const r = readJsonSafe(file, fallback);
    if (r.error) throw new UserError(`${path.relative(this.dir, file)}: не разобрать JSON, файл не изменён (${r.error})`);
    return r.value;
  }

  /** Файл карточек: массив или {cards:[...]}; wrap(cards) пишет в той же форме. */
  readCardsFile(file) {
    const v = this.readJsonForWrite(file, []);
    if (Array.isArray(v)) return { cards: v, wrap: (cards) => cards };
    if (v && typeof v === 'object' && Array.isArray(v.cards)) return { cards: v.cards, wrap: (cards) => ({ ...v, cards }) };
    throw new UserError(`${path.relative(this.dir, file)}: ожидался массив карточек или {"cards":[...]}, файл не изменён`);
  }

  /** Журнал {entries:[...]} (или старый массив) для дозаписи. */
  readLogFile(file) {
    const cur = this.readJsonForWrite(file, { entries: [] });
    const log = cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : { entries: Array.isArray(cur) ? cur : [] };
    if (!Array.isArray(log.entries)) log.entries = [];
    return log;
  }

  // ── узлы и граф ─────────────────────────────────────────
  graphState() {
    const snap = this.snapshot();
    return {
      source: snap.graphSource,
      sections: snap.graph.sections,
      nodes: snap.graph.nodes.map((n) => {
        const m = snap.mastery.get(n.id);
        return { ...n, mastery: m.mastery, status: m.status, blocked_by: m.blocked_by, cards: m.cards, trainers: m.trainers };
      }),
      edges: snap.graph.edges,
      counts: this.nodeStatusCounts(snap),
      thresholds: { mastered: MASTERED, unlock: require('./mastery').UNLOCK },
      errors: snap.errors,
    };
  }

  node(id) {
    const snap = this.snapshot();
    const n = snap.graph.nodes.find((x) => x.id === id);
    if (!n) throw new UserError(`нет узла ${id}`);
    const m = snap.mastery.get(id);
    const cards = snap.cards.list.filter((c) => c.node === id);
    const trainers = snap.trainers.list.filter((t) => (t.nodes || []).includes(id));
    const attempts = trainers.length
      ? this.db
          .prepare(`SELECT * FROM trainer_attempts WHERE trainer_id IN (${trainers.map(() => '?').join(',')}) ORDER BY ts DESC LIMIT 50`)
          .all(...trainers.map((t) => t.id))
          .map(attemptRow)
      : [];
    const bank = this.content.interviewBank().list.filter((q) => q.node === id);
    const titles = new Map(snap.graph.nodes.map((x) => [x.id, x.title]));
    const related = snap.graph.edges
      .filter((e) => e.from === id || e.to === id)
      .map((e) => ({ ...e, title: titles.get(e.from === id ? e.to : e.from) || null }));
    return {
      ...n,
      mastery: m.mastery,
      status: m.status,
      status_title: STATUS_TITLES[m.status],
      components: m.components,
      prereqs: m.prereqs.map((p) => ({ id: p, title: titles.get(p), mastery: snap.mastery.get(p).mastery })),
      blocked_by: m.blocked_by,
      competencies: m.competencies,
      edges: related,
      cards: cards.map((c) => ({ ...publicCard(c), state: snap.cardStates.has(c.id) ? stateRow(snap.cardStates.get(c.id), snap.now) : null })),
      trainers: trainers.map((t) => this.trainerBrief(snap, t)),
      attempts,
      interview_questions: bank.map((q) => ({ id: q.id, question: q.question, freq: q.freq, level: q.level })),
    };
  }

  // ── тренажёры ───────────────────────────────────────────
  trainersList() {
    const snap = this.snapshot();
    return { trainers: snap.trainers.list.map((t) => ({ ...this.trainerBrief(snap, t), attempts: this.db.prepare('SELECT COUNT(*) AS n FROM trainer_attempts WHERE trainer_id = ?').get(t.id).n })), errors: snap.trainers.errors };
  }

  trainer(id) {
    const t = this.content.trainers().list.find((x) => x.id === id);
    if (!t) throw new UserError(`нет тренажёра ${id}`);
    const { _file, ...rest } = t;
    return { ...rest, file: `trainers/${_file}`, attempts: this.attempts({ trainer: id }).attempts };
  }

  attempts({ trainer, limit = 100 } = {}) {
    const rows = trainer
      ? this.db.prepare('SELECT * FROM trainer_attempts WHERE trainer_id = ? ORDER BY ts DESC, id DESC LIMIT ?').all(trainer, parseLimit(limit, 100))
      : this.db.prepare('SELECT * FROM trainer_attempts ORDER BY ts DESC, id DESC LIMIT ?').all(parseLimit(limit, 100));
    return { attempts: rows.map(attemptRow) };
  }

  /** result: {score 0..1|0..100, submission?, ...прочее - в result}. В БД score хранится в шкале 0..100, наружу - 0..1. */
  attemptAdd(trainerId, result) {
    if (!trainerId) throw new UserError('нужен trainer_id');
    if (!result || typeof result !== 'object') throw new UserError('result - JSON-объект: {"score":0.8, ...}');
    const known = this.content.trainers().list.some((t) => t.id === trainerId);
    const { submission, score, ...rest } = result;
    const s = scorePercent(score);
    const ts = this.now().toISOString();
    const r = this.db
      .prepare('INSERT INTO trainer_attempts (trainer_id, ts, submission, result, score) VALUES (?, ?, ?, ?, ?)')
      .run(trainerId, ts, json(submission ?? null), json(Object.keys(rest).length ? rest : null), s);
    return { id: Number(r.lastInsertRowid), trainer_id: trainerId, ts, score: normScore(s), known_trainer: known };
  }

  // ── воронка ─────────────────────────────────────────────
  trackerList({ stage } = {}) {
    const rows = stage
      ? this.db.prepare('SELECT * FROM tracker WHERE stage = ? ORDER BY stage_ts DESC, id DESC').all(stage)
      : this.db.prepare('SELECT * FROM tracker ORDER BY stage_ts DESC, id DESC').all();
    return { stages: STAGES.map((s) => ({ id: s, title: STAGE_TITLES[s] })), items: rows.map(trackerRow), funnel: this.funnel() };
  }

  trackerAdd(obj) {
    if (!obj || typeof obj !== 'object') throw new UserError('нужен JSON: {"company":"...","role":"...","source":"hh"}');
    if (!obj.company || !String(obj.company).trim()) throw new UserError('company обязателен');
    const stage = obj.stage || 'found';
    if (!STAGES.includes(stage)) throw new UserError(`stage - одно из: ${STAGES.join(', ')}`);
    const ts = this.now().toISOString();
    const r = this.db
      .prepare(
        `INSERT INTO tracker (company, role, source, stage, stage_ts, salary_from, salary_to, notes, next_action, next_date, created_ts, url, max_stage)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(obj.company).trim(), obj.role ?? null, obj.source ?? null, stage, ts,
        numOrNull(obj.salary_from), numOrNull(obj.salary_to), obj.notes ?? null, obj.next_action ?? null, obj.next_date ?? null,
        ts, obj.url ?? null, stage === 'rejected' ? 'found' : stage
      );
    const id = Number(r.lastInsertRowid);
    this.event('tracker.add', { id, stage });
    return trackerRow(this.db.prepare('SELECT * FROM tracker WHERE id = ?').get(id));
  }

  trackerMove(id, stage) {
    return tx(this.db, () => this._trackerMove(id, stage));
  }

  _trackerMove(id, stage) {
    if (!STAGES.includes(stage)) throw new UserError(`stage - одно из: ${STAGES.join(', ')}`);
    const row = this.db.prepare('SELECT * FROM tracker WHERE id = ?').get(Number(id));
    if (!row) throw new UserError(`нет записи ${id} в воронке`);
    const ts = this.now().toISOString();
    let max = row.max_stage || row.stage;
    if (stage !== 'rejected' && stageIndex(stage) > stageIndex(max)) max = stage;
    this.db.prepare('UPDATE tracker SET stage = ?, stage_ts = ?, max_stage = ? WHERE id = ?').run(stage, ts, max, row.id);
    this.event('tracker.move', { id: row.id, from: row.stage, to: stage });
    return trackerRow(this.db.prepare('SELECT * FROM tracker WHERE id = ?').get(row.id));
  }

  trackerUpdate(id, patch) {
    return tx(this.db, () => this._trackerUpdate(id, patch));
  }

  _trackerUpdate(id, patch) {
    const row = this.db.prepare('SELECT * FROM tracker WHERE id = ?').get(Number(id));
    if (!row) throw new UserError(`нет записи ${id} в воронке`);
    const fields = ['company', 'role', 'source', 'salary_from', 'salary_to', 'notes', 'next_action', 'next_date', 'url'];
    const sets = [];
    const vals = [];
    for (const f of fields) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, f)) {
        if (f === 'company') {
          const company = patch.company == null ? '' : String(patch.company).trim();
          if (!company) throw new UserError('company не может быть пустым');
          sets.push('company = ?');
          vals.push(company);
          continue;
        }
        sets.push(`${f} = ?`);
        vals.push(f.startsWith('salary') ? numOrNull(patch[f]) : patch[f] === '' ? null : patch[f]);
      }
    }
    if (sets.length) this.db.prepare(`UPDATE tracker SET ${sets.join(', ')} WHERE id = ?`).run(...vals, row.id);
    if (patch && patch.stage && patch.stage !== row.stage) return this._trackerMove(row.id, patch.stage);
    return trackerRow(this.db.prepare('SELECT * FROM tracker WHERE id = ?').get(row.id));
  }

  trackerRemove(id) {
    const r = this.db.prepare('DELETE FROM tracker WHERE id = ?').run(Number(id));
    if (!r.changes) throw new UserError(`нет записи ${id} в воронке`);
    this.event('tracker.remove', { id: Number(id) });
    return { removed: Number(id) };
  }

  funnel() {
    const rows = this.db.prepare('SELECT * FROM tracker').all();
    const counts = Object.fromEntries(STAGES.map((s) => [s, 0]));
    const reached = Object.fromEntries(STAGES.filter((s) => s !== 'rejected').map((s) => [s, 0]));
    for (const r of rows) {
      counts[r.stage] = (counts[r.stage] || 0) + 1;
      const max = stageIndex(r.max_stage || r.stage);
      for (const s of Object.keys(reached)) if (stageIndex(s) <= max) reached[s] += 1;
    }
    const pairs = [['applied', 'hr'], ['hr', 'tech'], ['tech', 'final'], ['final', 'offer']];
    const conversions = pairs.map(([a, b]) => ({
      from: a,
      to: b,
      title: `${STAGE_TITLES[a]} -> ${STAGE_TITLES[b]}`,
      from_n: reached[a],
      to_n: reached[b],
      rate: reached[a] ? Math.round((reached[b] / reached[a]) * 1000) / 1000 : null,
    }));
    const now = this.now();
    const today = localDate(now);
    const dayStart = startOfLocalDay(now).toISOString();
    const appliedToday = this.db
      .prepare(`SELECT COUNT(*) AS n FROM events WHERE kind IN ('tracker.move','tracker.add') AND ts >= ? AND json_extract(payload, '$.' || CASE kind WHEN 'tracker.move' THEN 'to' ELSE 'stage' END) = 'applied'`)
      .get(dayStart).n;
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS).toISOString();
    const appliedWeek = this.db
      .prepare(`SELECT COUNT(*) AS n FROM events WHERE kind IN ('tracker.move','tracker.add') AND ts >= ? AND json_extract(payload, '$.' || CASE kind WHEN 'tracker.move' THEN 'to' ELSE 'stage' END) = 'applied'`)
      .get(weekAgo).n;
    const overdue = rows
      .filter((r) => r.next_date && r.next_date <= today && !['offer', 'rejected'].includes(r.stage))
      .map((r) => ({ id: r.id, company: r.company, next_action: r.next_action, next_date: r.next_date, stage: r.stage }));
    const cur = this.content.curriculum().value || {};
    const rawTarget = cur.funnel?.daily_applications;
    const startDay = Number(cur.funnel?.start_day) || 1;
    const dayNo = this.dayInfo().day || 1;
    const dailyTarget = dayNo < startDay ? 0
      : rawTarget === 0 || rawTarget === '0' ? 0
      : Number(rawTarget) || DEFAULT_DAILY_APPLICATIONS;
    const active = rows.filter((r) => !['offer', 'rejected', 'found'].includes(r.stage)).length;
    let next_step;
    if (counts.offer > 0) next_step = 'Есть оффер: сравнить условия и ответить в срок';
    else if (overdue.length) next_step = `Закрыть просроченный шаг: ${overdue[0].company} - ${overdue[0].next_action || 'следующий шаг'}`;
    else if (dailyTarget === 0 && !rows.length) next_step = startDay > 1 ? `Отклики с дня ${startDay}: сейчас резюме, профиль и подготовка` : 'Отклики не запланированы: резюме, профиль и подготовка';
    else if (appliedToday < dailyTarget) next_step = `Отправить ещё ${dailyTarget - appliedToday} откликов${counts.found ? ` (в «Найдено» ждут ${counts.found})` : ''}`;
    else if (counts.tech + counts.final > 0) next_step = 'Готовиться к тех-собесу: 2 вопроса из банка по темам вакансии';
    else next_step = 'Цель по откликам выполнена: найти 5 новых вакансий на завтра';
    return {
      counts,
      reached,
      conversions,
      total: rows.length,
      active,
      applied_today: appliedToday,
      applied_week: appliedWeek,
      daily_target: dailyTarget,
      overdue,
      next_step,
      stages: STAGES.map((s) => ({ id: s, title: STAGE_TITLES[s] })),
    };
  }

  // ── собес ───────────────────────────────────────────────
  interviewStats() {
    const m = new Map();
    for (const r of this.db
      .prepare(
        `SELECT question_id, COUNT(*) AS n, MAX(ts) AS last_ts,
          (SELECT grade FROM interview_attempts i2 WHERE i2.question_id = i1.question_id ORDER BY ts DESC, id DESC LIMIT 1) AS last_grade
         FROM interview_attempts i1 GROUP BY question_id`
      )
      .all())
      m.set(r.question_id, r);
    return m;
  }

  interviewList({ track, node, level } = {}) {
    const bank = this.content.interviewBank();
    const stats = this.interviewStats();
    const list = bank.list
      .filter((q) => (!track || (q.tracks || []).includes(track)) && (!node || q.node === node) && (!level || q.level === level))
      .map((q) => {
        const s = stats.get(q.id);
        return { ...q, attempts: s ? s.n : 0, last_grade: s ? s.last_grade : null, last_ts: s ? s.last_ts : null };
      })
      .sort((a, b) => (b.freq || 0) - (a.freq || 0));
    return { count: list.length, questions: list, errors: bank.errors };
  }

  interviewNext({ track, node, nodes, limit = 1 } = {}) {
    const now = this.now().getTime();
    const { questions } = this.interviewList({ track, node });
    const maxFreq = Math.max(1, ...questions.map((q) => q.freq || 0));
    const scored = questions.map((q) => {
      const f = (q.freq || 0) / maxFreq;
      let need;
      if (!q.attempts) need = 1;
      else {
        const days = (now - Date.parse(q.last_ts)) / DAY_MS;
        const g = q.last_grade || 1;
        need = ((4 - g) / 3) * 0.8 + Math.min(1, days / (g * 4)) * 0.2;
        if (g >= 3 && days < 3) need *= 0.2;
      }
      const boost = nodes && nodes.has(q.node) ? 0.25 : 0;
      return { q, p: f * 0.5 + need * 0.5 + boost };
    });
    scored.sort((a, b) => b.p - a.p);
    return { questions: scored.slice(0, parseLimit(limit, 1)).map((x) => ({ ...x.q, priority: Math.round(x.p * 1000) / 1000 })) };
  }

  interviewShow(id) {
    const q = this.content.interviewBank().list.find((x) => x.id === id);
    if (!q) throw new UserError(`нет вопроса ${id}`);
    const attempts = this.db.prepare('SELECT * FROM interview_attempts WHERE question_id = ? ORDER BY ts DESC, id DESC').all(id);
    return { ...q, attempts };
  }

  interviewGrade(id, grade, feedback, answer) {
    const g = Number(grade);
    if (![1, 2, 3, 4].includes(g)) throw new UserError('оценка 1..4');
    const known = this.content.interviewBank().list.some((q) => q.id === id);
    if (!known) throw new UserError(`нет вопроса ${id} в learning/interview-bank.json`);
    const ts = this.now().toISOString();
    const r = this.db
      .prepare('INSERT INTO interview_attempts (question_id, ts, answer_text, grade, feedback) VALUES (?, ?, ?, ?, ?)')
      .run(id, ts, answer ?? null, g, feedback ?? null);
    return { id: Number(r.lastInsertRowid), question_id: id, ts, grade: g, feedback: feedback ?? null };
  }

  // ── лайвкодинг ──────────────────────────────────────────
  /** trainer_id попыток задачи лайвкодинга в trainer_attempts. */
  static lcTrainerId(id) {
    return `livecoding:${id}`;
  }

  livecodingList() {
    const tasks = this.content.livecoding();
    const stats = new Map();
    for (const r of this.db
      .prepare(`SELECT trainer_id, COUNT(*) AS n, MAX(score) AS best, MAX(ts) AS last_ts FROM trainer_attempts WHERE trainer_id LIKE 'livecoding:%' GROUP BY trainer_id`)
      .all())
      stats.set(r.trainer_id, r);
    return {
      tasks: tasks.map((t) => {
        const st = stats.get(Recall.lcTrainerId(t.id));
        const best = st ? normScore(st.best) : null;
        const { readme, ...rest } = t;
        return {
          ...rest,
          command: `node --test ${t.path}`,
          attempts: st ? st.n : 0,
          best,
          last_ts: st ? st.last_ts : null,
          status: best == null ? 'new' : best >= 1 ? 'solved' : 'tried',
        };
      }),
    };
  }

  livecodingShow(id) {
    const t = this.content.livecoding().find((x) => x.id === id);
    if (!t) throw new UserError(`нет задачи livecoding/${id}`);
    return { ...t, command: `node --test ${t.path}`, attempts: this.attempts({ trainer: Recall.lcTrainerId(id) }).attempts };
  }

  livecodingOfDay(snap, day, curDay, todayIds) {
    const { tasks } = this.livecodingList();
    if (!tasks.length) return null;
    let t = curDay && curDay.livecoding ? tasks.find((x) => x.id === curDay.livecoding) : null;
    if (!t) t = tasks.find((x) => x.status !== 'solved' && Number(x.day) === day);
    if (!t) t = tasks.find((x) => x.status !== 'solved' && x.nodes.some((n) => todayIds.has(n)));
    if (!t) t = tasks.find((x) => x.status !== 'solved');
    return t || null;
  }

  // ── доказательства роста ────────────────────────────────
  /** Дневной снимок компетенций с наблюдениями (upsert только при изменении). */
  recordCompetencies(competencies) {
    const date = localDate(this.now());
    const get = this.db.prepare('SELECT p_known, observations FROM competency_history WHERE date = ? AND key = ?');
    const put = this.db.prepare(
      `INSERT INTO competency_history (date, key, p_known, observations) VALUES (?, ?, ?, ?)
       ON CONFLICT(date, key) DO UPDATE SET p_known = excluded.p_known, observations = excluded.observations`
    );
    for (const [k, v] of Object.entries(competencies)) {
      const obs = v.observations || 0;
      const row = get.get(date, k);
      if (row && Math.abs(row.p_known - v.p_known) < 1e-9 && row.observations === obs) continue;
      try {
        put.run(date, k, v.p_known, obs);
      } catch {
        // БД только на чтение - рост посчитается без снимка
      }
    }
  }

  /**
   * Что ученик уже сделал сам: решённые тренажёры и задачи, рост p_known компетенций,
   * вопросы собеса, где оценка выросла, ошибки из журнала, которые теперь вспоминает.
   * Только факты из БД и progress/*.json - без оценок «молодец».
   */
  growth({ snap, limit = 20 } = {}) {
    snap = snap || this.snapshot();
    const trainerTitle = new Map(snap.trainers.list.map((t) => [t.id, t.title]));
    const lcTitle = new Map(this.content.livecoding().map((t) => [Recall.lcTrainerId(t.id), t.title]));
    const items = [];

    // тренажёры и лайвкодинг: лучший результат и первая попытка
    for (const r of this.db
      .prepare(
        `SELECT trainer_id, COUNT(*) AS n, MAX(score) AS best, MAX(ts) AS last_ts,
          (SELECT score FROM trainer_attempts a2 WHERE a2.trainer_id = a1.trainer_id ORDER BY ts, id LIMIT 1) AS first
         FROM trainer_attempts a1 GROUP BY trainer_id`
      )
      .all()) {
      const best = normScore(r.best);
      const first = normScore(r.first);
      if (best == null || best < 0.7) continue;
      const lc = r.trainer_id.startsWith('livecoding:');
      const title = (lc ? lcTitle.get(r.trainer_id) : trainerTitle.get(r.trainer_id)) || r.trainer_id;
      const pctBest = Math.round(best * 100);
      const text =
        r.n > 1 && first != null && first < best
          ? `${lc ? 'Задача' : 'Тренажёр'} «${title}»: первая попытка ${Math.round(first * 100)} %, сейчас ${pctBest} % за ${plural(r.n, "попытку", "попытки", "попыток")}`
          : `${lc ? 'Задача' : 'Тренажёр'} «${title}»: решил сам, ${pctBest} %`;
      items.push({ kind: lc ? 'livecoding' : 'trainer', id: r.trainer_id, ts: r.last_ts, before: first, after: best, text });
    }

    // компетенции: самый ранний снимок против текущего значения
    this.recordCompetencies(snap.competencies);
    const keyTitles = (this.content.progress('competencies', {}) || {})._titles || {};
    for (const r of this.db
      .prepare(
        `SELECT h.key, h.p_known AS first, h.date FROM competency_history h
         JOIN (SELECT key, MIN(date) AS d FROM competency_history GROUP BY key) m ON m.key = h.key AND m.d = h.date`
      )
      .all()) {
      const cur = snap.competencies[r.key];
      if (!cur) continue;
      const delta = cur.p_known - r.first;
      if (delta < 0.05) continue;
      const nodeTitles = snap.graph.nodes.filter((n) => (n.competencies || []).includes(r.key)).map((n) => n.title).slice(0, 2);
      const title = cur.title || keyTitles[r.key] || (nodeTitles.length ? `${nodeTitles.join(', ')} (${r.key})` : r.key);
      items.push({
        kind: 'competency',
        id: r.key,
        ts: null,
        since: r.date,
        before: r.first,
        after: cur.p_known,
        text: `${title}: было ${Math.round(r.first * 100)} %, сейчас ${Math.round(cur.p_known * 100)} % (с ${ruDate(r.date)})`,
      });
    }

    // собес: первая оценка против последней
    const qTitle = new Map(this.content.interviewBank().list.map((q) => [q.id, q.question]));
    for (const r of this.db
      .prepare(
        `SELECT question_id, COUNT(*) AS n, MAX(ts) AS last_ts,
          (SELECT grade FROM interview_attempts i2 WHERE i2.question_id = i1.question_id ORDER BY ts, id LIMIT 1) AS first,
          (SELECT grade FROM interview_attempts i3 WHERE i3.question_id = i1.question_id ORDER BY ts DESC, id DESC LIMIT 1) AS last
         FROM interview_attempts i1 GROUP BY question_id`
      )
      .all()) {
      if (!(r.last >= 3)) continue;
      const q = qTitle.get(r.question_id) || r.question_id;
      const text = r.n > 1 && r.first < r.last ? `Собес «${q}»: оценка ${r.first} -> ${r.last} из 4` : `Собес «${q}»: ответ на ${r.last} из 4`;
      items.push({ kind: 'interview', id: r.question_id, ts: r.last_ts, before: r.n > 1 ? r.first : null, after: r.last, text });
    }

    // ошибки из журнала: карточки mistake, которые теперь вспоминаются
    const mistakeCards = snap.cards.list.filter((c) => (c.tags || []).includes('mistake'));
    let fixed = 0;
    for (const c of mistakeCards) {
      const st = snap.cardStates.get(c.id);
      if (st && st.state === fsrs.STATE.review && st.reps >= 2 && fsrs.cardRetrievability(st, snap.now) >= 0.8) fixed += 1;
    }
    if (fixed) items.push({ kind: 'mistakes', id: 'mistakes', ts: null, before: null, after: fixed, text: `${fixed} из ${mistakeCards.length} старых ошибок теперь вспоминаешь без подсказки` });

    const counts = this.nodeStatusCounts(snap);
    const reviews = this.db.prepare('SELECT COUNT(*) AS n, SUM(rating > 1) AS ok FROM review_log').get();
    const kindOrder = { trainer: 0, livecoding: 0, competency: 1, interview: 2, mistakes: 3 };
    items.sort((a, b) => (kindOrder[a.kind] - kindOrder[b.kind]) || String(b.ts || '').localeCompare(String(a.ts || '')));
    return {
      items: items.slice(0, parseLimit(limit, 20)),
      total: items.length,
      summary: {
        nodes_mastered: counts.mastered,
        nodes_learning: counts.learning,
        nodes_total: counts.total,
        reviews: reviews.n,
        recalled: reviews.ok || 0,
        trainers_solved: items.filter((i) => i.kind === 'trainer').length,
        livecoding_solved: items.filter((i) => i.kind === 'livecoding').length,
      },
    };
  }

  /** Запись рефлексии в progress/reflection_log.json (атомарно). */
  reflectionAdd(obj) {
    const text = obj && String(obj.text || obj.note || '').trim();
    if (!text) throw new UserError('нужен text');
    const file = path.join(this.dir, 'progress', 'reflection_log.json');
    const log = this.readLogFile(file);
    const entry = { date: localDate(this.now()), ts: this.now().toISOString(), text, ...(obj.mood ? { mood: obj.mood } : {}), source: obj.source || 'web' };
    log.entries.push(entry);
    writeJsonAtomic(file, log);
    return entry;
  }

  // ── засев журнала ошибок ────────────────────────────────
  /**
   * Ошибки ученика -> карточки FSRS (learning/cards/mistakes.json) + progress/mistakes_log.json.
   * Вход: массив или {mistakes:[...]}; элемент - {mistake|front, fix|back, node?, topic?, priority?: high|medium|periodic, id?, type?, choices?, answer?}.
   * Повторный засев той же ошибки (тот же id или текст) обновляет карточку, а не дублирует.
   */
  seedMistakes(input) {
    const arr = Array.isArray(input) ? input : input && Array.isArray(input.mistakes) ? input.mistakes : input ? [input] : [];
    if (!arr.length) throw new UserError('seed-mistakes: нужен массив [{"mistake":"...","fix":"...","node":"...","priority":"high"}]');
    const file = path.join(this.dir, 'learning', 'cards', 'mistakes.json');
    const logFile = path.join(this.dir, 'progress', 'mistakes_log.json');
    // оба файла читаем до записи: битый любой - ошибка, ничего не пишем
    const store = this.readCardsFile(file);
    const log = this.readLogFile(logFile);
    const cards = store.cards;
    const byId = new Map(cards.map((c, i) => [c.id, i]));
    const byFront = new Map(cards.map((c, i) => [c.front, i]));
    const others = this.content.cards().byId;
    const graphIds = new Set(this.content.graph().graph.nodes.map((n) => n.id));
    const added = [];
    const updated = [];
    const errors = [];
    const warnings = [];
    const logEntries = [];
    const ts = this.now().toISOString();
    for (const m of arr) {
      if (!m || typeof m !== 'object') {
        errors.push({ error: 'элемент - объект' });
        continue;
      }
      const front = String(m.front || m.mistake || m.question || '').trim();
      const back = String(m.back || m.fix || m.answer_text || m.correct || '').trim();
      if (!front) {
        errors.push({ id: m.id, error: 'нужен mistake (или front)' });
        continue;
      }
      const type = m.type || 'qa';
      if (type === 'qa' && !back) {
        errors.push({ id: m.id, error: 'нужен fix (или back): как правильно' });
        continue;
      }
      const priority = ['high', 'medium', 'periodic'].includes(m.priority) ? m.priority : 'medium';
      let id = m.id ? String(m.id) : null;
      if (!id && byFront.has(front)) id = cards[byFront.get(front)].id;
      if (!id) {
        let n = cards.length + added.length + 1;
        do id = `mist-${String(n++).padStart(3, '0')}`;
        while (byId.has(id) || others.has(id));
      }
      const owner = others.get(id);
      if (owner && owner._file !== 'mistakes.json') {
        errors.push({ id, error: `id уже занят в ${owner._file}` });
        continue;
      }
      const card = { id, node: m.node || null, type, front, ...(back ? { back } : {}), tags: ['mistake', priority, ...(m.topic ? [String(m.topic)] : [])] };
      if (type === 'choice') Object.assign(card, { choices: m.choices, answer: m.answer, explain: m.explain || back || undefined });
      if (!card.node) delete card.node;
      const err = validateCard(card);
      if (err) {
        errors.push({ id, error: err });
        continue;
      }
      if (card.node && graphIds.size && !graphIds.has(card.node)) warnings.push({ id, warning: `узла ${card.node} нет в графе` });
      if (byId.has(id)) {
        cards[byId.get(id)] = card;
        updated.push(id);
      } else {
        byId.set(id, cards.length);
        byFront.set(front, cards.length);
        cards.push(card);
        added.push(id);
        logEntries.push({ ts, topic: m.topic || null, node: card.node || null, mistake: front, fix: back || null, priority, card_id: id, source: 'seed' });
      }
    }
    if (added.length || updated.length) writeJsonAtomic(file, store.wrap(cards));
    if (logEntries.length) {
      const known = new Set(log.entries.map((e) => e && e.card_id).filter(Boolean));
      for (const e of logEntries) if (!known.has(e.card_id)) log.entries.push(e);
      writeJsonAtomic(logFile, log);
    }
    if (added.length || updated.length) this.event('mistakes.seed', { added, updated });
    return { file: path.relative(this.dir, file), added, updated, errors, warnings };
  }

  // ── события и прогресс ──────────────────────────────────
  event(kind, payload) {
    if (!kind) throw new UserError('нужен kind');
    const ts = this.now().toISOString();
    const r = this.db.prepare('INSERT INTO events (ts, kind, payload) VALUES (?, ?, ?)').run(ts, String(kind), json(payload ?? null));
    return { id: Number(r.lastInsertRowid), ts, kind };
  }

  events({ kind, limit = 50 } = {}) {
    const rows = kind
      ? this.db.prepare('SELECT * FROM events WHERE kind = ? ORDER BY id DESC LIMIT ?').all(kind, parseLimit(limit, 50))
      : this.db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ?').all(parseLimit(limit, 50));
    return { events: rows.map((r) => ({ ...r, payload: unjson(r.payload) })) };
  }

  progress() {
    const snap = this.snapshot();
    const now = snap.now;
    const compNodes = new Map();
    for (const n of snap.graph.nodes) for (const k of n.competencies || []) {
      if (!compNodes.has(k)) compNodes.set(k, []);
      compNodes.get(k).push({ id: n.id, title: n.title });
    }
    const competencies = Object.entries(snap.competencies)
      .map(([id, v]) => ({ id, title: v.title || null, p_known: v.p_known, observations: v.observations || 0, nodes: compNodes.get(id) || [] }))
      .sort((a, b) => a.p_known - b.p_known);
    const days = [];
    const start = startOfLocalDay(now);
    for (let i = 13; i >= 0; i--) {
      const d = new Date(start.getTime() - i * DAY_MS);
      const e = new Date(d.getTime() + DAY_MS);
      const r = this.db.prepare('SELECT COUNT(*) AS n, SUM(rating > 1) AS ok FROM review_log WHERE ts >= ? AND ts < ?').get(d.toISOString(), e.toISOString());
      days.push({ date: localDate(d), reviews: r.n, recalled: r.ok || 0 });
    }
    const totals = this.db.prepare('SELECT COUNT(*) AS n, SUM(rating > 1) AS ok FROM review_log').get();
    const week = days.slice(-7);
    const wn = week.reduce((a, d) => a + d.reviews, 0);
    const wok = week.reduce((a, d) => a + d.recalled, 0);
    const reflection = this.content.progress('reflection_log', { entries: [] }) || {};
    const mistakes = this.content.progress('mistakes_log', { entries: [] }) || {};
    const sections = snap.graph.sections
      .map((s) => {
        const ns = snap.graph.nodes.filter((n) => n.section === s.id);
        const ms = ns.map((n) => snap.mastery.get(n.id));
        return {
          id: s.id,
          title: s.title,
          order: s.order,
          nodes: ns.length,
          mastered: ms.filter((m) => m.status === 'mastered').length,
          mastery: ms.length ? Math.round((ms.reduce((a, m) => a + m.mastery, 0) / ms.length) * 1000) / 1000 : 0,
        };
      })
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const trainerTotals = this.db.prepare('SELECT COUNT(*) AS n, AVG(score) AS avg FROM trainer_attempts').get();
    const interviewTotals = this.db.prepare('SELECT COUNT(*) AS n, AVG(grade) AS avg FROM interview_attempts').get();
    return {
      ...this.dayInfo(),
      nodes: this.nodeStatusCounts(snap),
      sections,
      competencies,
      reviews: { days, total: totals.n, recall_rate_7d: wn ? Math.round((wok / wn) * 1000) / 1000 : null, cards_total: snap.cards.list.length, cards_seen: snap.cardStates.size },
      trainers: { attempts: trainerTotals.n, avg_score: normScore(trainerTotals.avg) },
      interview: { attempts: interviewTotals.n, avg_grade: interviewTotals.avg },
      reflection: (Array.isArray(reflection.entries) ? reflection.entries : []).slice(-20).reverse(),
      mistakes: (Array.isArray(mistakes.entries) ? mistakes.entries : []).slice(-20).reverse(),
      profile: pick(this.content.progress('profile', {}) || {}, ['name', 'goal', 'level', 'streak_current', 'streak_best', 'xp', 'level_title', 'last_session']),
    };
  }

  health() {
    const snap = this.snapshot();
    const bank = this.content.interviewBank();
    const cur = this.content.curriculum();
    return {
      dir: this.dir,
      graph_source: snap.graphSource,
      counts: {
        nodes: snap.graph.nodes.length,
        edges: snap.graph.edges.length,
        cards: snap.cards.list.length,
        trainers: snap.trainers.list.length,
        interview_questions: bank.list.length,
        curriculum_days: Array.isArray(cur.value?.days) ? cur.value.days.length : 0,
      },
      errors: [...snap.errors, ...bank.errors, ...cur.errors],
    };
  }
}

// ── helpers ───────────────────────────────────────────────
function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  const w = a > 10 && a < 20 ? many : b > 1 && b < 5 ? few : b === 1 ? one : many;
  return `${n} ${w}`;
}

function ruDate(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return y && d && m ? `${d}.${m}` : String(iso);
}

function pick(o, keys) {
  const out = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

function numOrNull(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function publicCard(c) {
  const { _file, ...rest } = c;
  return { ...rest, file: _file };
}

function cardBriefForList(c) {
  return { id: c.id, node: c.node, type: c.type, front: c.front, state: c.state ? c.state.state_name : 'new' };
}

const STATE_NAMES = ['new', 'learning', 'review', 'relearning'];
function stateRow(st, now) {
  return {
    state: st.state,
    state_name: STATE_NAMES[st.state] || 'new',
    due: st.due,
    stability: st.stability != null ? Math.round(st.stability * 100) / 100 : null,
    difficulty: st.difficulty != null ? Math.round(st.difficulty * 100) / 100 : null,
    reps: st.reps,
    lapses: st.lapses,
    last_review: st.last_review,
    retrievability: Math.round(fsrs.cardRetrievability(st, now) * 1000) / 1000,
  };
}

function attemptRow(r) {
  return { ...r, score: normScore(r.score), submission: unjson(r.submission), result: unjson(r.result) };
}

/** Вход score 0..1 (доля) или 0..100 (проценты) -> 0..100 для записи в БД. */
function scorePercent(x) {
  if (x == null || x === '' || !Number.isFinite(Number(x))) return null;
  const v = Number(x);
  return Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
}

/** limit: целое > 0, иначе дефолт. */
function parseLimit(v, def) {
  const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v);
  return Number.isInteger(n) && n > 0 ? n : def;
}

function trackerRow(r) {
  return { ...r, stage_title: STAGE_TITLES[r.stage] || r.stage };
}

function validateCard(c) {
  if (!c || typeof c !== 'object') return 'карточка - объект';
  if (!c.id || typeof c.id !== 'string') return 'нужен id (строка)';
  const type = c.type || 'qa';
  if (!CARD_TYPES.has(type)) return `type - qa, choice или cloze`;
  if (!c.front || typeof c.front !== 'string') return 'нужен front';
  if (type === 'qa' && !c.back) return 'qa: нужен back';
  if (type === 'choice') {
    if (!Array.isArray(c.choices) || c.choices.length < 2) return 'choice: нужно 2+ choices';
    if (!Number.isInteger(c.answer) || c.answer < 0 || c.answer >= c.choices.length) return 'choice: answer - индекс в choices';
  }
  if (type === 'cloze' && !/\{\{c\d+::.+?\}\}/.test(c.front)) return 'cloze: в front нужен пропуск {{c1::ответ}}';
  return null;
}

// ── CLI ───────────────────────────────────────────────────
const HELP = {
  usage: 'recall state <команда> [аргументы]',
  commands: {
    today: 'день плана, план на 3 ч, повторения, следующий урок, тренажёр дня, воронка',
    'due [--limit N] [--node id] [--extra-new]': 'очередь карточек к повторению; --node - только узел, --extra-new - все новые карточки узла сверх дневного лимита',
    'review <card_id> <1-4>': 'оценить карточку: 1 не вспомнил, 2 трудно, 3 вспомнил, 4 легко',
    'cards [--node id]': 'список карточек с состоянием',
    'cards add <json-file|json>': 'добавить карточки в learning/cards/custom.json',
    graph: 'граф с освоением и статусами узлов',
    'node <id>': 'узел: освоение, карточки, тренажёры, попытки',
    trainers: 'список тренажёров',
    'trainer <id>': 'тренажёр целиком с попытками',
    'attempts [--trainer id] [--limit N]': 'попытки тренажёров',
    'attempt add <trainer_id> <result-json>': 'записать попытку: {"score":0.8,"submission":{...},...}',
    'tracker list [--stage s]': 'воронка откликов',
    'tracker add <json>': 'добавить вакансию: {"company","role","source","stage","url","salary_from","salary_to","next_action","next_date"}',
    'tracker move <id> <stage>': `сменить стадию: ${STAGES.join('|')}`,
    'tracker update <id> <json>': 'поправить поля записи',
    'tracker remove <id>': 'удалить запись',
    'interview next [--track t] [--node id] [--limit N]': 'следующий вопрос собеса',
    'interview list [--track t] [--node id]': 'банк вопросов по частоте с попытками',
    'interview show <id>': 'вопрос с планом ответа и попытками',
    'interview grade <id> <1-4> [feedback] [--answer текст]': 'записать самооценку или оценку наставника',
    'event <kind> [json]': 'записать событие',
    'events [--kind k] [--limit N]': 'последние события',
    'livecoding [id]': 'задачи livecoding/<id>/: README, команда тестов, статус; попытка - attempt add livecoding:<id> {"score":1}',
    growth: 'доказательства роста: что решено самим, было - стало',
    'seed-mistakes <json-file|json>': 'журнал ошибок -> карточки FSRS (learning/cards/mistakes.json) и progress/mistakes_log.json',
    'reflect <json>': 'добавить запись рефлексии: {"text":"..."}',
    progress: 'компетенции, повторения, рефлексия, ошибки',
    health: 'что найдено в обучалке и ошибки разбора',
    readiness: 'готовность к собесу, шанс оффера (Монте-Карло), разбивка по секциям, топ-10 тем, что тянут вниз',
    'plan get <n>': 'день плана n: из progress/plan_overrides.json или curriculum',
    "plan set <n> '<json дня>' --reason \"...\"": 'перестроить день n целиком (атомарно, запись в log)',
    'plan reset <n> [--reason "..."]': 'убрать перестройку дня n, вернуть curriculum',
  },
};

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) args[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          args[a.slice(2)] = next;
          i++;
        } else args[a.slice(2)] = true;
      }
    } else args._.push(a);
  }
  return args;
}

function need(v, msg) {
  if (v === undefined || v === null || v === '') throw new UserError(msg);
  return v;
}

function dispatch(r, argv, cwd) {
  const a = parseArgs(argv);
  const [cmd, sub, x, y, z] = a._;
  switch (cmd) {
    case undefined:
    case 'help':
      return HELP;
    case 'today':
      return r.today();
    case 'due':
      return r.due({ limit: a.limit ?? 50, node: typeof a.node === 'string' ? a.node : null, extraNew: Boolean(a['extra-new']) });
    case 'review':
      return r.review(need(sub, 'review <card_id> <1-4>'), need(x, 'review <card_id> <1-4>'));
    case 'cards':
      if (sub === 'add') return r.cardsAdd(parseJsonArg(need(x, 'cards add <json-file>'), cwd));
      if (sub === 'list' || sub === undefined) return r.cardsList({ node: a.node });
      throw new UserError(`неизвестно: cards ${sub}`);
    case 'graph':
      return r.graphState();
    case 'node':
      return r.node(need(sub, 'node <id>'));
    case 'trainers':
      return r.trainersList();
    case 'trainer':
      return r.trainer(need(sub, 'trainer <id>'));
    case 'attempts':
      return r.attempts({ trainer: a.trainer, limit: a.limit ?? 100 });
    case 'attempt':
      if (sub !== 'add') throw new UserError('attempt add <trainer_id> <result-json>');
      return r.attemptAdd(need(x, 'нужен trainer_id'), parseJsonArg(need(y, 'нужен result-json'), cwd));
    case 'tracker':
      switch (sub || 'list') {
        case 'list':
          return r.trackerList({ stage: a.stage });
        case 'add':
          return r.trackerAdd(parseJsonArg(need(x, 'tracker add <json>'), cwd));
        case 'move':
          return r.trackerMove(need(x, 'tracker move <id> <stage>'), need(y, 'tracker move <id> <stage>'));
        case 'update':
          return r.trackerUpdate(need(x, 'tracker update <id> <json>'), parseJsonArg(need(y, 'tracker update <id> <json>'), cwd));
        case 'remove':
          return r.trackerRemove(need(x, 'tracker remove <id>'));
        default:
          throw new UserError(`неизвестно: tracker ${sub}`);
      }
    case 'interview':
      switch (sub || 'next') {
        case 'next':
          return r.interviewNext({ track: a.track, node: a.node, limit: a.limit ?? 1 });
        case 'list':
          return r.interviewList({ track: a.track, node: a.node, level: a.level });
        case 'show':
          return r.interviewShow(need(x, 'interview show <id>'));
        case 'grade':
          return r.interviewGrade(need(x, 'interview grade <id> <1-4>'), need(y, 'interview grade <id> <1-4>'), z ?? a.feedback, a.answer);
        default:
          throw new UserError(`неизвестно: interview ${sub}`);
      }
    case 'event':
      return r.event(need(sub, 'event <kind> [json]'), x ? parseJsonArg(x, cwd) : null);
    case 'events':
      return r.events({ kind: a.kind, limit: a.limit ?? 50 });
    case 'livecoding':
      return sub ? r.livecodingShow(sub) : r.livecodingList();
    case 'growth':
      return r.growth({ limit: a.limit ?? 20 });
    case 'seed-mistakes':
      return r.seedMistakes(parseJsonArg(need(sub, 'seed-mistakes <json-file|json>'), cwd));
    case 'reflect':
      return r.reflectionAdd(parseJsonArg(need(sub, 'reflect <json>'), cwd));
    case 'progress':
      return r.progress();
    case 'health':
      return r.health();
    case 'readiness':
      return r.readiness();
    case 'plan':
      switch (sub) {
        case 'get':
          return r.planGet(need(x, 'plan get <n>'));
        case 'set':
          return r.planSet(need(x, "plan set <n> '<json дня>' --reason \"...\""), parseJsonArg(need(y, 'нужен JSON дня'), cwd), typeof a.reason === 'string' ? a.reason : '');
        case 'reset':
          return r.planReset(need(x, 'plan reset <n>'), typeof a.reason === 'string' ? a.reason : '');
        default:
          throw new UserError('plan get <n> | plan set <n> <json> --reason "..." | plan reset <n>');
      }
    default:
      throw new UserError(`неизвестная команда: ${cmd}. Список: recall state help`);
  }
}

/**
 * CLI для агентов: возвращает JSON-ответ (bin/recall.js печатает его сам).
 * Ошибка - {error}, process.exitCode = 2 (ошибка ввода) или 1.
 * @param {string[]} argv
 * @param {{dir?: string, now?: () => Date, cwd?: string, print?: boolean, stdout?: {write(s:string):void}}} [opts]
 */
function cli(argv, opts = {}) {
  const dir = opts.dir || process.cwd();
  let r;
  let result;
  try {
    r = new Recall(dir, { now: opts.now });
    result = dispatch(r, argv, opts.cwd || process.cwd());
  } catch (e) {
    const user = e instanceof UserError || e instanceof SyntaxError || e.code === 'ENOENT';
    result = { error: e.message, ...(user ? {} : { stack: String(e.stack).split('\n').slice(0, 4) }) };
    process.exitCode = user ? 2 : 1;
  } finally {
    if (r) r.close();
  }
  if (opts.print) (opts.stdout || process.stdout).write(JSON.stringify(result, null, 2) + '\n');
  return result;
}

module.exports = { Recall, cli, dispatch, parseArgs, UserError, STAGES, STAGE_TITLES, STATUS_TITLES, validateCard, HELP };

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  cli(process.argv.slice(2).filter((x, i, arr) => !(x === '--dir' || arr[i - 1] === '--dir')), { dir: a.dir || process.cwd(), print: true });
}
