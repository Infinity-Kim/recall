'use strict';
/**
 * FSRS-5: планировщик интервальных повторений.
 * Оценки: 1 Again (не вспомнил), 2 Hard, 3 Good, 4 Easy.
 * Состояния карточки: 0 new, 1 learning, 2 review, 3 relearning.
 * Формулы - по алгоритму FSRS-5 (open-spaced-repetition), параметры по умолчанию FSRS-5.
 * Упрощение: без fuzz и без пошаговых learning steps; «Again» возвращает карточку через 10 минут.
 */

const DEFAULT_W = Object.freeze([
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
  1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
]);
const DECAY = -0.5;
const FACTOR = 19 / 81; // 0.9 ** (1 / DECAY) - 1
const DAY_MS = 86400000;
const AGAIN_DELAY_MS = 10 * 60 * 1000;

const STATE = Object.freeze({ new: 0, learning: 1, review: 2, relearning: 3 });

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function createScheduler({ w = DEFAULT_W, requestRetention = 0.9, maximumInterval = 36500 } = {}) {
  const initStability = (g) => Math.max(w[g - 1], 0.1);
  const initDifficultyRaw = (g) => w[4] - Math.exp(w[5] * (g - 1)) + 1;
  const initDifficulty = (g) => clamp(initDifficultyRaw(g), 1, 10);

  function nextDifficulty(d, g) {
    const delta = -w[6] * (g - 3);
    const damped = d + (delta * (10 - d)) / 9;
    const reverted = w[7] * initDifficultyRaw(4) + (1 - w[7]) * damped;
    return clamp(reverted, 1, 10);
  }

  function retrievability(elapsedDays, s) {
    if (!(s > 0)) return 0;
    return Math.pow(1 + (FACTOR * Math.max(0, elapsedDays)) / s, DECAY);
  }

  function nextRecallStability(d, s, r, g) {
    const hard = g === 2 ? w[15] : 1;
    const easy = g === 4 ? w[16] : 1;
    return s * (1 + Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * hard * easy);
  }

  function nextForgetStability(d, s, r) {
    const f = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]);
    return Math.min(f, s);
  }

  const nextShortTermStability = (s, g) => s * Math.exp(w[17] * (g - 3 + w[18]));

  function nextIntervalDays(s) {
    const raw = (s / FACTOR) * (Math.pow(requestRetention, 1 / DECAY) - 1);
    return clamp(Math.round(raw), 1, maximumInterval);
  }

  /**
   * Применить оценку к карточке.
   * card: {state, stability, difficulty, reps, lapses, last_review(ISO|null), due}
   * Возвращает новое состояние карточки и запись для review_log.
   */
  function review(card, rating, now = new Date()) {
    const g = Number(rating);
    if (![1, 2, 3, 4].includes(g)) throw new Error(`оценка должна быть 1..4, получено ${rating}`);
    const c = card || {};
    const state = c.state ?? STATE.new;
    const nowMs = now.getTime();
    const lastMs = c.last_review ? Date.parse(c.last_review) : null;
    const elapsed = lastMs == null ? 0 : Math.max(0, (nowMs - lastMs) / DAY_MS);
    let s = c.stability || 0;
    let d = c.difficulty || 0;
    let reps = (c.reps || 0) + 1;
    let lapses = c.lapses || 0;
    let nextState;
    let dueMs;
    const r = state === STATE.new ? 0 : retrievability(elapsed, s);

    if (state === STATE.new) {
      s = initStability(g);
      d = initDifficulty(g);
      nextState = g === 1 ? STATE.learning : STATE.review;
    } else {
      d = nextDifficulty(d, g);
      if (elapsed < 1) {
        s = nextShortTermStability(s, g);
        if (g === 1 && state === STATE.review) lapses += 1;
        nextState = g === 1 ? (state === STATE.review ? STATE.relearning : state) : STATE.review;
      } else if (g === 1) {
        s = nextForgetStability(d, s, r);
        lapses += 1;
        nextState = STATE.relearning;
      } else {
        s = nextRecallStability(d, s, r, g);
        nextState = STATE.review;
      }
    }
    s = Math.max(s, 0.01);
    let scheduledDays = 0;
    if (g === 1) dueMs = nowMs + AGAIN_DELAY_MS;
    else {
      scheduledDays = nextIntervalDays(s);
      dueMs = nowMs + scheduledDays * DAY_MS;
    }
    const next = {
      state: nextState,
      stability: s,
      difficulty: d,
      reps,
      lapses,
      last_review: now.toISOString(),
      due: new Date(dueMs).toISOString(),
    };
    const log = {
      rating: g,
      state_before: state,
      elapsed_days: elapsed,
      scheduled_days: scheduledDays,
      retrievability: r,
    };
    return { card: next, log };
  }

  /** Текущая вероятность вспомнить карточку (0 для новой). */
  function cardRetrievability(card, now = new Date()) {
    if (!card || !card.last_review || card.state === STATE.new) return 0;
    const elapsed = (now.getTime() - Date.parse(card.last_review)) / DAY_MS;
    return retrievability(elapsed, card.stability);
  }

  /** Интервалы для всех 4 оценок - для подсказок на кнопках. */
  function preview(card, now = new Date()) {
    const out = {};
    for (const g of [1, 2, 3, 4]) {
      const { card: n } = review(card, g, now);
      out[g] = Date.parse(n.due) - now.getTime();
    }
    return out;
  }

  return {
    w, requestRetention, initStability, initDifficulty, nextDifficulty, retrievability,
    nextRecallStability, nextForgetStability, nextShortTermStability, nextIntervalDays,
    review, cardRetrievability, preview,
  };
}

const defaultScheduler = createScheduler();

module.exports = { createScheduler, DEFAULT_W, DECAY, FACTOR, STATE, DAY_MS, ...defaultScheduler };
