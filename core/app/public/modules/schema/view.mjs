// Чистые функции отрисовки тренажёров: без DOM, их проверяют тесты в Node.

/**
 * Загрузка узла в процентах: одинаково на узле, в плашке и в панели.
 * До 999 % - «260 %», выше - кратность: «x26».
 */
export function utilText(u) {
  if (u == null || Number.isNaN(u)) return '-';
  if (!Number.isFinite(u)) return 'x∞';
  const p = Math.round(u * 100);
  if (p <= 999) return `${p} %`;
  return `x${Math.round(u).toLocaleString('ru-RU')}`;
}

function overlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * Где поставить плашку нагрузки на холсте, чтобы она не закрывала узлы.
 * badge {w, h} - размер плашки, canvas {w, h} - размер холста, nodes - прямоугольники узлов
 * в координатах холста, pad - отступ плашки от края.
 * Ответ: {pos: 'top'|'bottom', dy} - dy > 0 значит сдвинуть вид вниз на dy, чтобы узлы ушли из-под плашки сверху.
 */
export function badgePlacement({ badge, canvas, nodes, pad = 10, gap = 6 }) {
  const top = { x: pad, y: pad, w: badge.w, h: badge.h + gap };
  const bottom = { x: pad, y: canvas.h - pad - badge.h - gap, w: badge.w, h: badge.h + gap };
  const hitTop = nodes.filter((n) => overlaps(top, n));
  if (!hitTop.length) return { pos: 'top', dy: 0 };
  if (!nodes.some((n) => overlaps(bottom, n))) return { pos: 'bottom', dy: 0 };
  const minY = Math.min(...hitTop.map((n) => n.y));
  return { pos: 'top', dy: Math.ceil(top.y + top.h - minY) };
}

/**
 * Итог сценария по шагам: что выбрал ученик, почему это так, и верный вариант с объяснением при ошибке.
 */
export function scenarioReview(steps, picks) {
  return (steps || []).map((step, i) => {
    const options = step.options || [];
    const p = picks ? picks[i] : null;
    const opt = p != null ? options[p] || null : null;
    const right = options.filter((o) => o.correct).map((o) => ({ text: o.text, why: o.why || '' }));
    return {
      situation: step.situation,
      ok: Boolean(opt && opt.correct),
      picked: opt ? { text: opt.text, why: opt.why || '' } : null,
      right: opt && opt.correct ? [] : right,
    };
  });
}
