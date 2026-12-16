// Общие SVG-хелперы графа и редактора схем: создание элементов, стрелки, кольцо, пан и зум.

export const NS = 'http://www.w3.org/2000/svg';

/** s('rect', {x: 1, class: 'a'}, child...) - SVG-элемент. */
export function s(tag, attrs, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

/** Маркер-стрелка; cls - класс заливки (цвет из CSS). */
export function marker(id, cls = '', size = 7) {
  return s('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: size, markerHeight: size, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' },
    s('path', { d: 'M0,0 L10,5 L0,10 z', class: cls }));
}

/** Дуга-кольцо доли frac (0..1) по часовой от 12 часов. */
export function arc(cx, cy, r, frac) {
  const f = Math.max(0, Math.min(1, frac || 0));
  if (f <= 0) return '';
  if (f >= 0.999) return `M${cx},${cy - r} a${r},${r} 0 1,1 0,${2 * r} a${r},${r} 0 1,1 0,${-2 * r}`;
  const a = f * 2 * Math.PI;
  const x = cx + r * Math.sin(a);
  const y = cy - r * Math.cos(a);
  return `M${cx},${cy - r} A${r},${r} 0 ${f > 0.5 ? 1 : 0},1 ${x.toFixed(2)},${y.toFixed(2)}`;
}

/** Плавная горизонтальная кривая от правого края одного узла к левому другого. */
export function hcurve(x1, y1, x2, y2) {
  if (x2 <= x1 + 8) {
    // обратная стрелка: огибаем снизу
    const dy = Math.max(30, Math.abs(y2 - y1) / 2);
    return `M${x1},${y1} C${x1 + 60},${y1 + dy} ${x2 - 60},${y2 + dy} ${x2},${y2}`;
  }
  const dx = Math.max(24, (x2 - x1) / 2);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

/** Точка на границе прямоугольника (cx, cy, w, h) по направлению к (tx, ty). */
export function rectEdgePoint(cx, cy, w, h, tx, ty) {
  const dx = tx - cx;
  const dy = ty - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const sx = Math.abs(dx) / (w / 2);
  const sy = Math.abs(dy) / (h / 2);
  const k = 1 / Math.max(sx, sy);
  return { x: cx + dx * k, y: cy + dy * k };
}

/**
 * Пан и зум для <svg> с одним корневым <g> (viewport).
 * Тянуть фон - пан, колесо/тачпад - зум к курсору (с ctrl или без), двойной клик по фону - вписать.
 * isBackground(target) решает, можно ли начинать пан с этого элемента.
 */
export function panZoom(svg, viewport, { min = 0.15, max = 3, onChange, isBackground } = {}) {
  let t = { x: 0, y: 0, k: 1 };
  const apply = () => {
    viewport.setAttribute('transform', `translate(${t.x.toFixed(1)},${t.y.toFixed(1)}) scale(${t.k.toFixed(4)})`);
    onChange && onChange(t);
  };
  const rect = () => svg.getBoundingClientRect();
  const toWorld = (clientX, clientY) => {
    const r = rect();
    return { x: (clientX - r.left - t.x) / t.k, y: (clientY - r.top - t.y) / t.k };
  };
  const zoomAt = (k, sx, sy) => {
    const nk = Math.max(min, Math.min(max, k));
    t = { x: sx - ((sx - t.x) * nk) / t.k, y: sy - ((sy - t.y) * nk) / t.k, k: nk };
    apply();
  };
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = rect();
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 40 && !e.deltaX) {
      zoomAt(t.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
    } else {
      t = { ...t, x: t.x - e.deltaX, y: t.y - e.deltaY };
      apply();
    }
  }, { passive: false });
  let drag = null;
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (isBackground && !isBackground(e.target)) return;
    drag = { x: e.clientX, y: e.clientY, t0: { ...t }, moved: false, id: e.pointerId };
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    if (!drag.moved) {
      drag.moved = true;
      svg.setPointerCapture(e.pointerId);
      svg.classList.add('panning');
    }
    t = { ...drag.t0, x: drag.t0.x + dx, y: drag.t0.y + dy };
    apply();
  });
  const end = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    if (drag.moved) {
      svg.classList.remove('panning');
      // клик после пана не должен снимать выделение
      const stop = (ev) => { ev.stopPropagation(); };
      svg.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => svg.removeEventListener('click', stop, { capture: true }), 0);
    }
    drag = null;
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);

  const api = {
    get: () => ({ ...t }),
    set(nt) {
      t = { ...t, ...nt };
      apply();
    },
    toWorld,
    zoomBy(f) {
      const r = rect();
      zoomAt(t.k * f, r.width / 2, r.height / 2);
    },
    /** Вписать прямоугольник мира {x, y, w, h}; kMin/kMax ограничивают масштаб. */
    fit(b, { pad = 24, kMin = min, kMax = 1.2, align = 'center' } = {}) {
      const r = rect();
      if (!r.width || !b.w) return;
      const k = Math.max(kMin, Math.min(kMax, (r.width - 2 * pad) / b.w, (r.height - 2 * pad) / b.h));
      const x = align === 'left' ? pad - b.x * k : (r.width - b.w * k) / 2 - b.x * k;
      const y = align === 'left' && b.h * k > r.height ? pad - b.y * k : (r.height - b.h * k) / 2 - b.y * k;
      t = { x, y, k };
      apply();
    },
    /** Поставить точку мира в центр, масштаб k (по умолчанию текущий). */
    center(wx, wy, k = t.k) {
      const r = rect();
      t = { x: r.width / 2 - wx * k, y: r.height / 2 - wy * k, k };
      apply();
    },
  };
  apply();
  return api;
}

/** Скачать текст файлом. */
export function download(name, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Подключить CSS модуля один раз. */
export function useCss(href) {
  if (document.querySelector(`link[data-mod-css="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.modCss = href;
  document.head.append(link);
}

/** Очищает el и кладёт детей; null, false и true пропускает (Element.append превратил бы null в текст «null»). */
export function fill(el, ...kids) {
  while (el.firstChild) el.firstChild.remove();
  for (const k of kids.flat(Infinity)) if (k != null && k !== false && k !== true) el.append(k);
  return el;
}
