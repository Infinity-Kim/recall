// Загрузка общих библиотек сервера (lib/schema-validate.js, lib/schema-grade.js) и каталога компонентов.
// Один исходник для Node и браузера: сервер отдаёт текст, здесь он исполняется с module-шимом.

const cache = new Map();

function evalUmd(source) {
  const m = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', source)(m, m.exports);
  return m.exports;
}

export function lib(api, name) {
  if (!cache.has(name)) {
    const p = api.get(`/api/schema/lib/${name}`).then((r) => evalUmd(r.source));
    p.catch(() => cache.delete(name));
    cache.set(name, p);
  }
  return cache.get(name);
}

export function catalog(api) {
  if (!cache.has('_catalog')) {
    const p = api.get('/api/schema/components');
    p.catch(() => cache.delete('_catalog'));
    cache.set('_catalog', p);
  }
  return cache.get('_catalog');
}

export const TYPES = {
  schema: { title: 'Схема', many: 'Схемы систем', about: 'Собери архитектуру из компонентов и проверь её нагрузкой' },
  estimate: { title: 'Оценка', many: 'Оценка нагрузки', about: 'Посчитай RPS, железо и объём на салфетке' },
  scenario: { title: 'Сценарий', many: 'Сценарии', about: 'Разбери ситуацию на проде по шагам' },
  order: { title: 'Порядок', many: 'Порядок шагов', about: 'Расставь шаги процесса в верном порядке' },
};

/** Число с пробелами тысяч: 10 500. */
export function fmtNum(n, digits = 0) {
  if (n == null || Number.isNaN(n)) return '-';
  if (!Number.isFinite(n)) return '∞';
  return Number(n).toLocaleString('ru-RU', { maximumFractionDigits: digits });
}

/** Коротко: 1,2 тыс., 3,4 млн. */
export function short(n) {
  if (n == null || !Number.isFinite(n)) return n == null ? '-' : '∞';
  const a = Math.abs(n);
  if (a >= 1e6) return `${fmtNum(n / 1e6, 1)} млн`;
  if (a >= 1e4) return `${fmtNum(n / 1e3, 0)} тыс.`;
  if (a >= 1e3) return `${fmtNum(n / 1e3, 1)} тыс.`;
  return fmtNum(n, a < 10 ? 1 : 0);
}

export function ms(n) {
  if (n == null) return '-';
  if (!Number.isFinite(n)) return '∞';
  return n >= 1000 ? `${fmtNum(n / 1000, 1)} с` : `${fmtNum(n, n < 10 ? 1 : 0)} мс`;
}
