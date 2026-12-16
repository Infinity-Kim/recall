'use strict';
/**
 * Освоение узла графа и статусы.
 * mastery = взвешенное среднее доступных сигналов:
 *   cards   (0.4) - средняя retrievability карточек узла с поправкой на зрелость:
 *                   R * min(1, stability / MATURE_DAYS); новая карточка = 0. Без поправки карточка,
 *                   повторённая 1 раз сегодня, давала бы R = 1 и «освоенный» узел;
 *   comp    (0.3) - средний p_known компетенций узла из progress/competencies.json;
 *   trainer (0.3) - лучший score тренажёров узла (в БД 0..100, здесь 0..1).
 * Сигналы, которых у узла нет, не учитываются, веса перенормируются.
 * Компетенция без наблюдений (observations = 0) - не сигнал: её p_known - стартовая оценка.
 * Статусы:
 *   locked    - есть пререквизит (ребро requires -> узел) с mastery < UNLOCK; ребро requires,
 *               замыкающее цикл (и петля), не учитывается - предупреждение в errors результата;
 *   mastered  - mastery >= MASTERED;
 *   learning  - есть активность (повторения, наблюдения компетенций, попытки) и mastery < MASTERED;
 *   available - иначе.
 */
const fsrs = require('./fsrs');

const WEIGHTS = Object.freeze({ cards: 0.4, comp: 0.3, trainer: 0.3 });
const MASTERED = 0.8;
const UNLOCK = 0.6;
const MATURE_DAYS = 10;

/** score попытки из БД (шкала 0..100) -> 0..1. */
function normScore(x) {
  if (x == null || x === '' || Number.isNaN(Number(x))) return null;
  return Math.max(0, Math.min(1, Number(x) / 100));
}

/**
 * @param {object} p
 * @param {{nodes, edges}} p.graph
 * @param {Array} p.cards - карточки контента ({id,node})
 * @param {Map<string,object>} p.cardStates - card_id -> строка card_state
 * @param {object} p.competencies - {key: {p_known, observations}}
 * @param {Array} p.trainers - тренажёры ({id, nodes})
 * @param {Map<string,number>} p.trainerBest - trainer_id -> лучший score
 * @param {Date} [p.now]
 * @returns {Map<string, object>} - у Map есть поле errors: предупреждения (цикл в requires)
 */
function computeMastery({ graph, cards = [], cardStates = new Map(), competencies = {}, trainers = [], trainerBest = new Map(), now = new Date() }) {
  const nodes = graph.nodes || [];
  const ids = new Set(nodes.map((n) => n.id));
  const cardsByNode = new Map();
  for (const c of cards) {
    if (!c.node) continue;
    if (!cardsByNode.has(c.node)) cardsByNode.set(c.node, []);
    cardsByNode.get(c.node).push(c);
  }
  const trainersByNode = new Map();
  for (const t of trainers) {
    for (const nid of t.nodes || []) {
      if (!trainersByNode.has(nid)) trainersByNode.set(nid, []);
      trainersByNode.get(nid).push(t);
    }
  }

  const base = new Map();
  for (const n of nodes) {
    const ncards = cardsByNode.get(n.id) || [];
    let rSum = 0;
    let reviewed = 0;
    let dueNow = 0;
    for (const c of ncards) {
      const st = cardStates.get(c.id);
      if (st && st.last_review) {
        reviewed += 1;
        rSum += fsrs.cardRetrievability(st, now) * Math.min(1, (st.stability || 0) / MATURE_DAYS);
        if (st.due && Date.parse(st.due) <= now.getTime()) dueNow += 1;
      }
    }
    const cardsVal = ncards.length ? rSum / ncards.length : null;

    const compKeys = (n.competencies || []).filter((k) => competencies[k]);
    const observed = compKeys.filter((k) => (competencies[k].observations || 0) > 0);
    const compVal = observed.length ? observed.reduce((a, k) => a + competencies[k].p_known, 0) / observed.length : null;

    const ntr = trainersByNode.get(n.id) || [];
    let best = null;
    let attempted = 0;
    for (const t of ntr) {
      const b = normScore(trainerBest.get(t.id));
      if (b != null) {
        attempted += 1;
        best = best == null ? b : Math.max(best, b);
      }
    }

    const comps = { cards: cardsVal, comp: compVal, trainer: best };
    // Карточки без единого повторения не сигнал, если есть другие сигналы
    if (reviewed === 0 && (compVal != null || best != null)) comps.cards = null;
    let wsum = 0;
    let acc = 0;
    for (const [k, v] of Object.entries(comps)) {
      if (v == null) continue;
      wsum += WEIGHTS[k];
      acc += WEIGHTS[k] * v;
    }
    const mastery = wsum ? acc / wsum : 0;
    const active = reviewed > 0 || observed.length > 0 || attempted > 0;
    base.set(n.id, {
      id: n.id,
      mastery: Math.round(mastery * 1000) / 1000,
      active,
      components: comps,
      cards: { total: ncards.length, reviewed, due: dueNow, avg_retrievability: reviewed ? rSum / reviewed : null },
      competencies: compKeys.map((k) => ({ id: k, p_known: competencies[k].p_known, observations: competencies[k].observations || 0 })),
      trainers: { total: ntr.length, attempted, best },
    });
  }

  // prereqs: to -> [from]; ребро, по которому from уже достижим из to, замыкает цикл - пропускаем
  const errors = [];
  const prereqs = new Map();
  const after = new Map(); // from -> [to] по принятым рёбрам
  const reaches = (a, b) => {
    const seen = new Set([a]);
    const stack = [a];
    while (stack.length) {
      const x = stack.pop();
      if (x === b) return true;
      for (const y of after.get(x) || []) if (!seen.has(y)) { seen.add(y); stack.push(y); }
    }
    return false;
  };
  for (const e of graph.edges || []) {
    if ((e.type || 'requires') !== 'requires') continue;
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    if (e.from === e.to) {
      errors.push(`граф: петля requires на узле ${e.from} не учитывается в блокировке`);
      continue;
    }
    if (reaches(e.to, e.from)) {
      errors.push(`граф: ребро requires ${e.from} -> ${e.to} замыкает цикл и не учитывается в блокировке`);
      continue;
    }
    if (!after.has(e.from)) after.set(e.from, []);
    after.get(e.from).push(e.to);
    if (!prereqs.has(e.to)) prereqs.set(e.to, []);
    prereqs.get(e.to).push(e.from);
  }

  for (const [id, m] of base) {
    const pre = prereqs.get(id) || [];
    const blocking = pre.filter((p) => base.get(p).mastery < UNLOCK);
    m.prereqs = pre;
    m.blocked_by = blocking;
    if (m.mastery >= MASTERED && m.active) m.status = 'mastered';
    else if (blocking.length) m.status = 'locked';
    else if (m.active) m.status = 'learning';
    else m.status = 'available';
  }
  base.errors = errors;
  return base;
}

module.exports = { computeMastery, WEIGHTS, MASTERED, UNLOCK, MATURE_DAYS, normScore };
