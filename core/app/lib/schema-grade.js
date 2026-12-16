/**
 * Проверка тренажёров estimate, scenario, order. Общий код для браузера и Node (UMD, без I/O).
 * Node: require('./schema-grade.js'). Браузер: исходник из GET /api/schema/lib/grade -> window.RecallGrade.
 *
 * Счёт везде 0..100 (POST /api/attempts нормализует сам).
 */
(function (root) {
  'use strict';

  const MULT = [
    [/(млрд|bn|b)$/i, 1e9],
    [/(млн|mln|m|м)$/i, 1e6],
    [/(тыс|k|к)$/i, 1e3],
  ];

  const TOLERANCE = 0.25;

  /**
   * «10 500», «1,5», «10,000», «10k», «2 млн», «2 млрд», «7.3e3» -> число; мусор -> null.
   * Запятая - разделитель тысяч, если за ней ровно 3 цифры («10,000», «1,000,000»), иначе десятичная.
   */
  function parseNumber(input) {
    if (typeof input === 'number') return Number.isFinite(input) ? input : null;
    if (input == null) return null;
    let s = String(input).trim().replace(/[\s  _']/g, '').replace(/,(?=\d{3}(?!\d))/g, '').replace(',', '.');
    if (!s) return null;
    let k = 1;
    for (const [re, m] of MULT) {
      if (re.test(s)) {
        s = s.replace(re, '');
        k = m;
        break;
      }
    }
    if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
    const v = Number(s) * k;
    return Number.isFinite(v) ? v : null;
  }

  /** Попадание в допуск: |v - a| <= tol * |a|; при a = 0 - |v| <= tol. */
  function withinTolerance(value, answer, tolerance) {
    const tol = typeof tolerance === 'number' && tolerance >= 0 ? tolerance : TOLERANCE;
    if (value == null || !Number.isFinite(value)) return false;
    if (answer === 0) return Math.abs(value) <= tol;
    return Math.abs(value - answer) <= tol * Math.abs(answer) + 1e-9;
  }

  function gradeEstimate(trainer, answers) {
    const qs = (trainer && trainer.questions) || [];
    const items = qs.map((q, i) => {
      const value = parseNumber(answers && answers[i]);
      const ok = withinTolerance(value, q.answer, q.tolerance);
      const ratio = value != null && q.answer ? value / q.answer : null;
      return {
        ask: q.ask,
        value,
        answer: q.answer,
        unit: q.unit || '',
        tolerance: typeof q.tolerance === 'number' ? q.tolerance : TOLERANCE,
        ok,
        empty: value == null,
        ratio: ratio == null ? null : Math.round(ratio * 100) / 100,
        explain: q.explain || '',
      };
    });
    const correct = items.filter((x) => x.ok).length;
    return { type: 'estimate', score: items.length ? Math.round((100 * correct) / items.length) : 0, correct, total: items.length, items };
  }

  function correctOptions(step) {
    return ((step && step.options) || []).map((o, i) => (o.correct ? i : -1)).filter((i) => i >= 0);
  }

  /** picks[i] - индекс первого выбранного варианта на шаге i (null - не ответил). */
  function gradeScenario(trainer, picks) {
    const steps = (trainer && trainer.steps) || [];
    const items = steps.map((st, i) => {
      const p = picks ? picks[i] : null;
      const correct = correctOptions(st);
      const opt = p != null && st.options ? st.options[p] : null;
      return {
        situation: st.situation,
        picked: p == null ? null : p,
        ok: p != null && correct.includes(p),
        correct,
        why: opt ? opt.why || '' : '',
      };
    });
    const ok = items.filter((x) => x.ok).length;
    return { type: 'scenario', score: items.length ? Math.round((100 * ok) / items.length) : 0, correct: ok, total: items.length, items };
  }

  /** Длина наибольшей возрастающей подпоследовательности - сколько шагов уже стоят в верном взаимном порядке. */
  function lisLength(arr) {
    const tails = [];
    for (const x of arr) {
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (tails[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      tails[lo] = x;
    }
    return tails.length;
  }

  /**
   * order - перестановка индексов исходного items (items в тренажёре - верный порядок).
   * Счёт - доля LIS: один шаг не на месте стоит одного пункта, а не сдвигает все.
   */
  function gradeOrder(trainer, order) {
    const items = (trainer && trainer.items) || [];
    const n = items.length;
    const seq = Array.isArray(order) ? order.filter((x) => Number.isInteger(x) && x >= 0 && x < n) : [];
    const valid = seq.length === n && new Set(seq).size === n;
    if (!valid) return { type: 'order', score: 0, valid: false, total: n, in_place: 0, lis: 0, positions: [] };
    const lis = lisLength(seq);
    const positions = seq.map((idx, pos) => ({ item: items[idx], index: idx, pos, ok: idx === pos }));
    return {
      type: 'order',
      valid: true,
      score: n ? Math.round((100 * lis) / n) : 0,
      total: n,
      in_place: positions.filter((p) => p.ok).length,
      lis,
      positions,
      exact: lis === n,
    };
  }

  /** Детерминированное перемешивание (mulberry32), гарантированно не равное исходному при n >= 2. */
  function shuffledOrder(n, seed) {
    let a = (typeof seed === 'number' ? seed : hash(String(seed || 'recall'))) >>> 0;
    const rnd = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const idx = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    if (n >= 2 && idx.every((v, i) => v === i)) [idx[0], idx[1]] = [idx[1], idx[0]];
    return idx;
  }

  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** Единая точка: тип берётся из тренажёра. */
  function grade(trainer, submission) {
    const t = trainer && trainer.type;
    if (t === 'estimate') return gradeEstimate(trainer, submission && submission.answers);
    if (t === 'scenario') return gradeScenario(trainer, submission && submission.picks);
    if (t === 'order') return gradeOrder(trainer, submission && submission.order);
    throw new Error(`grade: тип ${t} проверяет schema-validate`);
  }

  const api = { TOLERANCE, parseNumber, withinTolerance, gradeEstimate, gradeScenario, gradeOrder, lisLength, shuffledOrder, grade };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.RecallGrade = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
