// Общие помощники UI: DOM, форматирование, мини-markdown. Можно импортировать из модулей: import { h } from '/lib/ui.js'

/** h('div', {class: 'x', onclick: fn}, 'текст', child, [children]) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class' || k === 'className') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (v === true) el.setAttribute(k, '');
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false || c === true) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

/** Склонение: plural(5, 'карточка', 'карточки', 'карточек') */
export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}
export const pl = (n, one, few, many) => `${n} ${plural(n, one, few, many)}`;

export function pct(x, digits = 0) {
  if (x == null || Number.isNaN(x)) return '-';
  return `${(x * 100).toFixed(digits)} %`;
}

/** Длительность интервала: 10 мин, 3 д, 2 мес. */
export function dur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} мин`;
  const hrs = Math.round(m / 60);
  if (hrs < 24) return `${hrs} ч`;
  const d = Math.round(ms / 86400000);
  if (d < 31) return `${d} д`;
  const mo = Math.round(d / 30);
  if (mo < 12) return `${mo} мес`;
  return `${(d / 365).toFixed(1)} г`;
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
export function date(iso) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
export function dateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${date(iso)}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
export function hm(min) {
  const h0 = Math.floor(min / 60);
  const m = min % 60;
  return `${h0}:${String(m).padStart(2, '0')}`;
}

export const STATUS = {
  locked: 'закрыт',
  available: 'доступен',
  learning: 'в работе',
  mastered: 'освоен',
};
export function statusBadge(status) {
  const cls = { mastered: 'good', learning: 'warn', available: 'accent', locked: '' }[status] || '';
  return h('span', { class: `badge ${cls}` }, h('span', { class: `status-dot st-${status}` }), STATUS[status] || status);
}

export function meter(v, cls = '') {
  const w = Math.max(0, Math.min(1, v || 0)) * 100;
  return h('div', { class: `meter ${cls}`, title: pct(v) }, h('i', { style: { width: `${w}%` } }));
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

/** Мини-markdown: заголовки, списки, абзацы, код. */
export function md(text) {
  const out = [];
  let list = null;
  let code = null;
  const close = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('```')) {
      if (code) {
        out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
        code = null;
      } else {
        close();
        code = [];
      }
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    let m;
    if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {
      close();
      const lvl = Math.min(4, m[1].length + 1);
      out.push(`<h${lvl}>${inline(m[2])}</h${lvl}>`);
    } else if ((m = /^\s*[-*]\s+(.*)$/.exec(line))) {
      if (list !== 'ul') {
        close();
        list = 'ul';
        out.push('<ul>');
      }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      if (list !== 'ol') {
        close();
        list = 'ol';
        out.push('<ol>');
      }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if (!line.trim()) {
      close();
    } else {
      close();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  close();
  return h('div', { class: 'md', html: out.join('\n') });
}

export function empty(title, text, action) {
  return h('div', { class: 'empty' }, h('h3', null, title), text ? h('p', null, text) : null, action || null);
}

export function cmdLine(text, api, label = 'Копировать') {
  return h('div', { class: 'cmd' }, h('span', { title: text }, text), h('button', { class: 'btn btn-sm', type: 'button', onclick: () => api.copy(text) }, label));
}
