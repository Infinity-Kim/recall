'use strict';
/**
 * Готовность к собесу по контракту learning/readiness.json:
 *   readiness = sum(w * mastery) / sum(w) по узлам графа с весом;
 *   p_offer - Монте-Карло: loops собесов по questions вопросов, тема вопроса - по весу,
 *   ответ верен с p = mastery темы, собес пройден при доле верных >= pass_ratio,
 *   p_offer = P(пройдено собесов >= offers_needed).
 * Нет файла - веса из interview_freq узлов. PRNG детерминированный (seed), результат воспроизводим.
 */

const DEFAULT_INTERVIEW = Object.freeze({ loops: 4, questions: 8, pass_ratio: 0.7, offers_needed: 1, runs: 5000 });
const DEFAULT_THRESHOLD = Object.freeze({ ready: 0.85, p_offer: 0.9 });
const DEFAULT_SEED = 20261216;
const MAX_RUNS = 200000;
const TOP_GAPS = 10;

/** mulberry32: быстрый детерминированный PRNG -> [0, 1). */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

function posInt(v, def, max = Infinity) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : def;
}

function ratio(v, def) {
  const n = Number(v);
  return v != null && Number.isFinite(n) && n >= 0 && n <= 1 ? n : def;
}

/** Параметры собеса и пороги с дефолтами; кривые значения - предупреждение и дефолт. */
function normalizeConfig(cfg, warnings) {
  const iv = (cfg && cfg.interview) || {};
  const th = (cfg && cfg.threshold) || {};
  const interview = {
    loops: posInt(iv.loops, DEFAULT_INTERVIEW.loops, 100),
    questions: posInt(iv.questions, DEFAULT_INTERVIEW.questions, 100),
    pass_ratio: ratio(iv.pass_ratio, DEFAULT_INTERVIEW.pass_ratio),
    offers_needed: posInt(iv.offers_needed, DEFAULT_INTERVIEW.offers_needed, 100),
    runs: posInt(iv.runs, DEFAULT_INTERVIEW.runs, MAX_RUNS),
  };
  for (const k of Object.keys(DEFAULT_INTERVIEW)) {
    if (iv[k] !== undefined && iv[k] !== interview[k]) warnings.push(`readiness.json: interview.${k} = ${JSON.stringify(iv[k])} не подходит, взято ${interview[k]}`);
  }
  if (interview.offers_needed > interview.loops) {
    warnings.push(`readiness.json: offers_needed ${interview.offers_needed} больше loops ${interview.loops} - шанс оффера всегда 0`);
  }
  const threshold = { ready: ratio(th.ready, DEFAULT_THRESHOLD.ready), p_offer: ratio(th.p_offer, DEFAULT_THRESHOLD.p_offer) };
  const seedRaw = cfg && cfg.seed != null ? Number(cfg.seed) : NaN;
  const seed = Number.isInteger(seedRaw) ? seedRaw : DEFAULT_SEED;
  return { interview, threshold, seed };
}

/**
 * Монте-Карло шанса оффера.
 * @param {number[]} weights - веса тем (> 0)
 * @param {number[]} mastery - вероятность верного ответа по теме, 0..1
 */
function simulateOffer(weights, mastery, interview, seed = DEFAULT_SEED) {
  const n = weights.length;
  if (!n) return 0;
  const cum = new Float64Array(n);
  let s = 0;
  for (let i = 0; i < n; i++) cum[i] = s += weights[i];
  const total = s;
  const need = Math.ceil(interview.pass_ratio * interview.questions - 1e-9);
  const rnd = prng(seed);
  const { runs, loops, questions, offers_needed: offers } = interview;
  let success = 0;
  for (let r = 0; r < runs; r++) {
    let passed = 0;
    for (let l = 0; l < loops; l++) {
      let ok = 0;
      for (let q = 0; q < questions; q++) {
        const x = rnd() * total;
        let lo = 0;
        let hi = n - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (cum[mid] > x) hi = mid;
          else lo = mid + 1;
        }
        if (rnd() < mastery[lo]) ok += 1;
      }
      if (ok >= need) passed += 1;
      // ранний выход: цель уже достигнута или недостижима
      if (passed >= offers || passed + (loops - l - 1) < offers) break;
    }
    if (passed >= offers) success += 1;
  }
  return success / runs;
}

/**
 * @param {object} p
 * @param {{nodes, sections}} p.graph
 * @param {Map<string,{mastery:number}>} p.mastery
 * @param {object|null} p.config - содержимое learning/readiness.json или null
 * @param {string} [p.source]
 */
function computeReadiness({ graph, mastery, config = null, source = null }) {
  const warnings = [];
  const nodes = graph.nodes || [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const { interview, threshold, seed } = normalizeConfig(config, warnings);

  const fileWeights = config && config.weights && typeof config.weights === 'object' && !Array.isArray(config.weights) ? config.weights : null;
  let weightSource;
  const items = [];
  if (fileWeights && Object.keys(fileWeights).length) {
    weightSource = 'readiness.weights';
    const unknown = [];
    for (const [id, w] of Object.entries(fileWeights)) {
      const n = byId.get(id);
      if (!n) { unknown.push(id); continue; }
      const v = Number(w);
      if (!Number.isFinite(v) || v <= 0) { warnings.push(`readiness.json: вес ${id} = ${JSON.stringify(w)} - нужно число > 0, узел пропущен`); continue; }
      items.push({ n, w: v });
    }
    if (unknown.length) warnings.push(`readiness.json: нет в графе узлов ${unknown.slice(0, 10).join(', ')}${unknown.length > 10 ? ` и ещё ${unknown.length - 10}` : ''} - веса пропущены`);
  } else {
    weightSource = 'graph.interview_freq';
    for (const n of nodes) {
      const v = Number(n.interview_freq);
      if (Number.isFinite(v) && v > 0) items.push({ n, w: v });
    }
  }

  const m = (id) => {
    const x = mastery.get(id);
    return x && Number.isFinite(x.mastery) ? Math.max(0, Math.min(1, x.mastery)) : 0;
  };
  let wSum = 0;
  let acc = 0;
  for (const it of items) {
    it.m = m(it.n.id);
    wSum += it.w;
    acc += it.w * it.m;
  }
  const readiness = wSum > 0 ? acc / wSum : null;
  const pOffer = wSum > 0 ? simulateOffer(items.map((x) => x.w), items.map((x) => x.m), interview, seed) : null;

  const secTitle = new Map((graph.sections || []).map((s, i) => [s.id, { title: s.title || s.id, order: s.order ?? i }]));
  const bySec = new Map();
  for (const it of items) {
    const sid = it.n.section || 'other';
    if (!bySec.has(sid)) bySec.set(sid, { id: sid, title: secTitle.get(sid)?.title || sid, order: secTitle.get(sid)?.order ?? 999, nodes: 0, weight: 0, acc: 0 });
    const s = bySec.get(sid);
    s.nodes += 1;
    s.weight += it.w;
    s.acc += it.w * it.m;
  }
  const sections = [...bySec.values()]
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .map((s) => ({
      id: s.id,
      title: s.title,
      nodes: s.nodes,
      weight: r3(s.weight),
      weight_share: r3(s.weight / wSum),
      readiness: r3(s.acc / s.weight),
      gap_share: r3((s.weight - s.acc) / wSum),
    }));

  const gaps = items
    .map((it) => ({ it, gap: it.w * (1 - it.m) }))
    .filter((x) => x.gap > 0)
    .sort((a, b) => b.gap - a.gap || a.it.n.id.localeCompare(b.it.n.id))
    .slice(0, TOP_GAPS)
    .map(({ it, gap }) => ({
      id: it.n.id,
      title: it.n.title || it.n.id,
      section: it.n.section || null,
      weight: r3(it.w),
      mastery: r3(it.m),
      status: mastery.get(it.n.id)?.status || null,
      gap: r3(gap),
      gap_share: r3(gap / wSum),
    }));

  const ready = readiness != null && pOffer != null && readiness >= threshold.ready && pOffer >= threshold.p_offer;
  return {
    source,
    weight_source: weightSource,
    readiness: r3(readiness),
    p_offer: r3(pOffer),
    ready,
    threshold,
    interview,
    seed,
    nodes_weighted: items.length,
    weight_total: r3(wSum),
    sections,
    top_gaps: gaps,
    notes: (config && typeof config.notes === 'string' && config.notes) || null,
    warnings,
  };
}

module.exports = { computeReadiness, simulateOffer, prng, DEFAULT_INTERVIEW, DEFAULT_THRESHOLD, DEFAULT_SEED };
