'use strict';
// Синтетический граф обучалки на 150-300 узлов для проверки читаемости и раскладки.
// bigGraph(n, seed) -> {sections, nodes, edges}; competencies(graph, seed) -> progress/competencies.json
const SECTIONS = [
  ['js', 'JavaScript'], ['ts', 'TypeScript'], ['vue', 'Vue'], ['web', 'Веб-платформа'], ['algo', 'Алгоритмы'],
  ['net', 'Сети и HTTP'], ['linux', 'Linux'], ['db', 'Базы данных'], ['cache', 'Кэш'], ['queue', 'Очереди'],
  ['infra', 'Инфраструктура'], ['obs', 'Наблюдаемость'], ['sd', 'System Design'], ['ai', 'AI-native'],
  ['agents', 'Оркестрация агентов'], ['job', 'Поиск работы'],
];
const WORDS = ['основы', 'замыкания', 'события', 'промисы', 'генерики', 'реактивность', 'индексы', 'транзакции', 'репликация',
  'шардирование', 'кэш-aside', 'инвалидация', 'идемпотентность', 'ретраи', 'метрики', 'логи', 'трейсинг', 'балансировка',
  'контейнеры', 'k8s', 'CI/CD', 'безопасность', 'CORS и cookies', 'тестирование', 'профилирование', 'очереди задач',
  'стриминг', 'RAG', 'эвалы', 'MCP', 'промпты', 'резюме', 'воронка откликов', 'самопрезентация', 'лайвкодинг', 'SSR'];

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bigGraph(n = 260, seed = 7) {
  const r = rng(seed);
  const sections = SECTIONS.map(([id, title], i) => ({ id, title, order: i + 1 }));
  const nodes = [];
  const edges = [];
  const bySec = new Map(sections.map((s) => [s.id, []]));
  for (let i = 0; i < n; i++) {
    const s = sections[Math.min(sections.length - 1, Math.floor((i / n) * sections.length))];
    const list = bySec.get(s.id);
    const k = list.length;
    const id = `${s.id}.t${k + 1}`;
    const word = WORDS[Math.floor(r() * WORDS.length)];
    const node = {
      id, title: `${s.title}: ${word}${k > 6 ? ' (углубление)' : ''}`, section: s.id,
      turn: k < 6 ? 1 : k < 12 ? 2 : 3, competencies: [`c_${id}`], skill: `${s.id}-${k + 1}`,
      days: [1 + (i % 30)], summary: `Тема ${k + 1} секции «${s.title}».`, interview_freq: Math.floor(r() * 20), est_minutes: 30 + Math.floor(r() * 4) * 15,
    };
    // внутри секции: цепочка с ветвлениями
    if (k > 0) {
      edges.push({ from: list[Math.max(0, k - 1 - Math.floor(r() * Math.min(k, 3)))], to: id, type: 'requires' });
      if (k > 3 && r() < 0.3) edges.push({ from: list[Math.floor(r() * (k - 1))], to: id, type: 'requires' });
    }
    // межсекционные пререквизиты из более ранних секций
    const si = sections.indexOf(s);
    if (si > 0 && r() < 0.18) {
      const prev = bySec.get(sections[Math.floor(r() * si)].id);
      if (prev.length) edges.push({ from: prev[Math.floor(r() * prev.length)], to: id, type: 'requires' });
    }
    if (nodes.length > 5 && r() < 0.1) edges.push({ from: nodes[Math.floor(r() * nodes.length)].id, to: id, type: 'related' });
    list.push(id);
    nodes.push(node);
  }
  const seen = new Set();
  return { version: 1, sections, nodes, edges: edges.filter((e) => e.from !== e.to && !seen.has(`${e.from}>${e.to}`) && seen.add(`${e.from}>${e.to}`)) };
}

/** Освоение: первые узлы секций освоены, дальше в работе - чтобы на скриншоте были все 4 статуса. */
function competencies(graph, seed = 3) {
  const r = rng(seed);
  const out = {};
  const pos = new Map();
  for (const n of graph.nodes) {
    const k = (pos.get(n.section) || 0) + 1;
    pos.set(n.section, k);
    const key = n.competencies[0];
    if (k <= 2) out[key] = { p_known: 0.9 + r() * 0.08, observations: 4 };
    else if (k <= 4 && r() < 0.6) out[key] = { p_known: 0.35 + r() * 0.4, observations: 2 };
  }
  return out;
}

module.exports = { bigGraph, competencies, SECTIONS };
