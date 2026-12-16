#!/usr/bin/env node
/**
 * recall - CLI для AI-обучалок на переиспользуемом педагогическом ядре.
 * Работает одинаково для Claude Code и OpenAI Codex.
 *
 * Команды:
 *   recall init <name> --domain "..." [--lang русский] [--research]
 *   recall update [--dir .] [--dry-run] [--from <репо recall>]
 *   recall sync [--dir .]                 зеркало скиллов и агентов для Codex + AGENTS.md
 *   recall research --domain "..." [--dir .]
 *   recall doctor [--dir .]
 *   recall serve [--port 4317] [--dir .]  веб-интерфейс (recall-core/app/server.js)
 *   recall state <subcmd> ... [--dir .]   состояние для агентов, печатает JSON
 *   recall train [--dir .]                терминальный тренажёр
 *
 * Два режима запуска:
 *   - из репо recall: node <recall>/bin/recall.js ...  (init и update берут ядро отсюда)
 *   - из обучалки:    node recall-core/bin/recall.js ... (всё, кроме init/update; для них --from <репо recall>)
 *
 * Зависимостей нет - только встроенные модули Node.
 * Ядро копируется (без симлинков, ради Windows). update не трогает доменные файлы и progress/.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Установленный CLI лежит в <обучалка>/recall-core/bin/recall.js
const INSTALLED = path.basename(__dirname) === 'bin'
  && path.basename(path.dirname(__dirname)) === 'recall-core'
  && !fs.existsSync(path.join(__dirname, '..', 'core'));
const REPO_ROOT = INSTALLED ? null : path.resolve(__dirname, '..');

const MIN_NODE = [22, 5];
const CODEX_DESC_LIMIT = 1024;          // прежний предел description у скиллов Codex
const AGENTS_MD_LIMIT = 32 * 1024;      // project_doc_max_bytes Codex по умолчанию
const MIRROR_MARK = '.recall-mirror';

// ── утилиты ───────────────────────────────────────────────
const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m',
};
const log = (m) => console.log(m);
const ok = (m) => log(`${C.green}✓${C.reset} ${m}`);
const warn = (m) => log(`${C.yellow}!${C.reset} ${m}`);
const err = (m) => log(`${C.red}✗${C.reset} ${m}`);
const head = (m) => log(`\n${C.bold}${C.cyan}${m}${C.reset}`);
const die = (m) => { err(m); process.exit(1); };

function readManifest(repoRoot) {
  const candidates = [];
  if (repoRoot) candidates.push(path.join(repoRoot, 'core-files.json'));
  candidates.push(path.join(__dirname, 'core-files.json'), path.join(__dirname, '..', 'core-files.json'));
  for (const p of candidates) if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  return die('Не найден core-files.json рядом с CLI.');
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 2) { args[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { args[key] = next; i++; }
      else { args[key] = true; }
    } else {
      args._.push(a);
    }
  }
  return args;
}

const SKIP_COPY = new Set(['node_modules', '.DS_Store']);

function copyRecursive(src, dst, { overwrite = true, transform = null } = {}) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (SKIP_COPY.has(entry)) continue;
      copyRecursive(path.join(src, entry), path.join(dst, entry), { overwrite, transform });
    }
  } else {
    if (!overwrite && fs.existsSync(dst)) return;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (transform && /\.(md|json|txt)$/.test(src)) {
      fs.writeFileSync(dst, transform(fs.readFileSync(src, 'utf8')));
    } else {
      fs.copyFileSync(src, dst);
    }
  }
}

function slugify(s) {
  return s.toLowerCase().trim()
    .replace(/[^a-zа-я0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '');
}

function makeTransform(placeholders) {
  return (content) => {
    for (const [token, value] of Object.entries(placeholders)) {
      content = content.split(`{{${token}}}`).join(value);
    }
    return content;
  };
}

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }

function listFiles(dir, base = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_COPY.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Папка обучалки: --dir, иначе ближайшая вверх с .recall.json, иначе корень установленной обучалки. */
function resolveDir(args) {
  if (args.dir && args.dir !== true) return path.resolve(process.cwd(), args.dir);
  let d = process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(d, '.recall.json'))) return d;
    const parent = path.dirname(d);
    if (parent === d) break;
    d = parent;
  }
  if (INSTALLED) return path.resolve(__dirname, '..', '..');
  return process.cwd();
}

/** Репо recall для init/update: --from или репо, из которого запущен CLI. */
function resolveRepo(args, cmd) {
  if (args.from && args.from !== true) {
    const r = path.resolve(process.cwd(), args.from);
    if (!fs.existsSync(path.join(r, 'core-files.json')) || !fs.existsSync(path.join(r, 'core'))) {
      die(`${r} не похоже на репо recall (нет core-files.json или core/).`);
    }
    return r;
  }
  if (REPO_ROOT) return REPO_ROOT;
  return die(`«${cmd}» берёт ядро из репо recall. Запусти: node <путь к recall>/bin/recall.js ${cmd} --dir .  или добавь --from <путь к recall>.`);
}

function nodeVersionOk() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  return maj > MIN_NODE[0] || (maj === MIN_NODE[0] && min >= MIN_NODE[1]);
}

function sqliteAvailable() {
  try { require('node:sqlite'); return true; } catch { return false; }
}

// ── frontmatter ───────────────────────────────────────────
/** Простой разбор YAML frontmatter: скаляры и блоки `>-`/`|`. Хватает для SKILL.md и агентов. */
function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { data: null, body: text };
  const lines = m[1].split(/\r?\n/);
  const data = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].trim();
    if (/^[>|][-+]?$/.test(val)) {
      const folded = val.startsWith('>');
      const block = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1] === '')) {
        block.push(lines[++i].trim());
      }
      val = folded ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').trim();
    } else {
      val = val.replace(/^["'](.*)["']$/, '$1');
    }
    data[key] = val;
  }
  return { data, body: text.slice(m[0].length) };
}

// ── Codex: зеркало скиллов, агенты, AGENTS.md ────────────
const codexAgentName = (name) => name.replace(/-/g, '_');

function tomlString(s) {
  return JSON.stringify(s); // JSON-строка - валидная базовая строка TOML
}

function tomlMultiline(s) {
  if (!s.includes("'''")) return `'''\n${s}'''`;
  return tomlString(s);
}

/** .claude/agents/<имя>.md -> .codex/agents/<имя_>.toml */
function agentMdToToml(text, fallbackName) {
  const { data, body } = parseFrontmatter(text);
  const name = codexAgentName((data && data.name) || fallbackName);
  const description = (data && data.description) || `Агент ${name}`;
  const instructions = body.trim() + '\n';
  return [
    `# Собрано recall sync из .claude/agents/${fallbackName}.md. Не правь руками: правь .md и запусти sync.`,
    `name = ${tomlString(name)}`,
    `description = ${tomlString(description)}`,
    `developer_instructions = ${tomlMultiline(instructions)}`,
    '',
  ].join('\n');
}

/** Ожидаемое содержимое зеркала: { 'skill/file': Buffer } */
function expectedSkillMirror(dir) {
  const src = path.join(dir, '.claude', 'skills');
  const out = new Map();
  if (!fs.existsSync(src)) return out;
  for (const skill of fs.readdirSync(src).sort()) {
    if (skill.startsWith('_')) continue; // служебные скиллы (_шаблон и т.п.) в Codex не зеркалим
    const sdir = path.join(src, skill);
    if (!fs.statSync(sdir).isDirectory() || !fs.existsSync(path.join(sdir, 'SKILL.md'))) continue;
    for (const f of listFiles(sdir)) out.set(`${skill}/${f}`, fs.readFileSync(path.join(sdir, f)));
    const { data } = parseFrontmatter(fs.readFileSync(path.join(sdir, 'SKILL.md'), 'utf8'));
    const yamlKey = `${skill}/agents/openai.yaml`;
    if (data && String(data['disable-model-invocation']) === 'true' && !out.has(yamlKey)) {
      out.set(yamlKey, Buffer.from(
        '# Собрано recall sync: в Claude Code у скилла disable-model-invocation: true\npolicy:\n  allow_implicit_invocation: false\n'));
    }
  }
  return out;
}

function expectedCodexAgents(dir) {
  const src = path.join(dir, '.claude', 'agents');
  const out = new Map();
  if (!fs.existsSync(src)) return out;
  for (const f of fs.readdirSync(src).filter(x => x.endsWith('.md')).sort()) {
    const base = f.replace(/\.md$/, '');
    const toml = agentMdToToml(fs.readFileSync(path.join(src, f), 'utf8'), base);
    out.set(`${codexAgentName(base)}.toml`, Buffer.from(toml));
  }
  return out;
}

/** Вклеивает строки-импорты Claude Code вида `@path` (Codex их не понимает). */
function inlineImports(text, baseDir) {
  return text.split('\n').map((line) => {
    const m = line.match(/^@(\S+)\s*$/);
    if (!m) return line;
    const p = path.resolve(baseDir, m[1].replace(/^~(?=\/)/, require('os').homedir()));
    if (!fs.existsSync(p)) return line;
    return `<!-- из ${m[1]} -->\n${fs.readFileSync(p, 'utf8').trim()}\n<!-- /из ${m[1]} -->`;
  }).join('\n');
}

const AGENTS_HEADER = `<!-- Собрано recall sync. Не правь руками: правь CLAUDE.md, потом node recall-core/bin/recall.js sync -->
# Инструкции для Codex

Этот файл - те же инструкции, что CLAUDE.md для Claude Code: доменная часть обучалки и ядро recall.

## Как это устроено в Codex
- Скиллы лежат в \`.agents/skills/<имя>/SKILL.md\` - копия \`.claude/skills\`. Где в тексте ниже \`.claude/skills/X\` - это тот же скилл. Вызов скилла - \`$имя\` (в Claude Code - \`/имя\`).
- Сабагенты \`work_reviewer\` и \`quiz_master\` - в \`.codex/agents/\`. Codex грузит их только в доверенном проекте. Если сабагента нет - сделай его работу сам по \`.claude/agents/<имя>.md\`.
- Где в тексте «субагент через Agent tool» - в Codex попроси запустить сабагента по имени.
- Состояние общее с Claude Code и вебом: \`progress/*.json\` и \`node recall-core/bin/recall.js state ...\`.
`;

function buildAgentsMd(dir) {
  const parts = [AGENTS_HEADER];
  const claudeMd = path.join(dir, 'CLAUDE.md');
  const coreMd = path.join(dir, 'recall-core', 'CLAUDE.core.md');
  if (fs.existsSync(claudeMd)) {
    parts.push('---\n<!-- из CLAUDE.md -->\n' + inlineImports(fs.readFileSync(claudeMd, 'utf8'), dir).trim() + '\n');
  }
  if (fs.existsSync(coreMd)) {
    parts.push('---\n<!-- из recall-core/CLAUDE.core.md -->\n' + inlineImports(fs.readFileSync(coreMd, 'utf8'), path.dirname(coreMd)).trim() + '\n');
  }
  return parts.join('\n');
}

function writeTree(root, files) {
  for (const [rel, buf] of files) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, buf);
  }
}

/** Пересобирает всё для Codex. Возвращает число файлов. CLAUDE.md и .claude/ не трогает. */
function syncCodex(dir, { quiet = false } = {}) {
  // 1. скиллы: .agents/skills пересобирается целиком
  const skillsDst = path.join(dir, '.agents', 'skills');
  fs.rmSync(skillsDst, { recursive: true, force: true });
  const skills = expectedSkillMirror(dir);
  writeTree(skillsDst, skills);
  fs.writeFileSync(path.join(skillsDst, MIRROR_MARK),
    'Папка собрана recall sync из .claude/skills. Правь скиллы в .claude/skills, потом sync.\n');
  // 2. агенты: свои .toml рядом с чужими не удаляем, только перезаписываем
  const agentsDst = path.join(dir, '.codex', 'agents');
  const agents = expectedCodexAgents(dir);
  writeTree(agentsDst, agents);
  // 3. AGENTS.md
  const agentsMd = buildAgentsMd(dir);
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), agentsMd);
  if (!quiet) {
    ok(`Codex: ${new Set([...skills.keys()].map(k => k.split('/')[0])).size} скиллов в .agents/skills`);
    ok(`Codex: ${agents.size} агентов в .codex/agents`);
    ok(`Codex: AGENTS.md (${Buffer.byteLength(agentsMd)} байт)`);
  }
  return { skills: skills.size, agents: agents.size, agentsMdBytes: Buffer.byteLength(agentsMd) };
}

/** Проверка паритета Claude/Codex. Возвращает { problems: [], warnings: [] }. */
function checkCodexParity(dir) {
  const problems = [];
  const warnings = [];
  const want = expectedSkillMirror(dir);
  const mirror = path.join(dir, '.agents', 'skills');
  const have = new Set(listFiles(mirror).filter(f => f !== MIRROR_MARK));
  const wantSkills = new Set([...want.keys()].map(k => k.split('/')[0]));
  const haveSkills = new Set([...have].filter(f => f.endsWith('/SKILL.md') && f.split('/').length === 2).map(f => f.split('/')[0]));
  const missing = [...wantSkills].filter(s => !haveSkills.has(s));
  const extra = [...haveSkills].filter(s => !wantSkills.has(s));
  const changed = new Set();
  for (const [rel, buf] of want) {
    const p = path.join(mirror, rel);
    if (!fs.existsSync(p) || !fs.readFileSync(p).equals(buf)) changed.add(rel.split('/')[0]);
  }
  for (const rel of have) if (!want.has(rel)) changed.add(rel.split('/')[0]);
  for (const s of missing) changed.delete(s);
  for (const s of extra) changed.delete(s);
  if (missing.length) problems.push(`нет в .agents/skills: ${missing.join(', ')}`);
  if (extra.length) problems.push(`лишние в .agents/skills (нет в .claude/skills): ${extra.join(', ')}`);
  if (changed.size) problems.push(`отличаются от .claude/skills: ${[...changed].join(', ')}`);

  const wantAgents = expectedCodexAgents(dir);
  for (const [rel, buf] of wantAgents) {
    const p = path.join(dir, '.codex', 'agents', rel);
    if (!fs.existsSync(p)) problems.push(`нет агента Codex .codex/agents/${rel}`);
    else if (!fs.readFileSync(p).equals(buf)) problems.push(`агент .codex/agents/${rel} устарел`);
  }

  const agentsMdPath = path.join(dir, 'AGENTS.md');
  if (!fs.existsSync(agentsMdPath)) problems.push('нет AGENTS.md');
  else {
    const actual = fs.readFileSync(agentsMdPath, 'utf8');
    if (actual !== buildAgentsMd(dir)) problems.push('AGENTS.md устарел: CLAUDE.md или CLAUDE.core.md менялись после sync');
    if (Buffer.byteLength(actual) > AGENTS_MD_LIMIT) {
      warnings.push(`AGENTS.md ${Buffer.byteLength(actual)} байт > ${AGENTS_MD_LIMIT}: Codex прочтёт только начало (project_doc_max_bytes)`);
    }
  }
  return { problems, warnings, skills: wantSkills.size, agents: wantAgents.size };
}

// ── проверка контента по форматам договора ────────────────
const COMPONENT_TYPES = new Set(['client', 'cdn', 'dns', 'lb', 'api_gateway', 'service', 'worker', 'cache',
  'db_primary', 'db_replica', 'db_shard', 'queue', 'stream', 'object_storage', 'search', 'vector_db',
  'llm_api', 'llm_gateway', 'agent', 'tool_server', 'scheduler', 'monitoring']);
const PROTOCOLS = new Set(['http', 'grpc', 'websocket', 'sql', 'amqp', 'kafka', 'redis', 's3', 'mcp']);
const EDGE_TYPES = new Set(['requires', 'related', 'part_of']);
const RULE_KINDS = new Set(['requires_component', 'no_spof', 'path', 'forbid_edge', 'edge_protocol',
  'capacity', 'writes_to_primary', 'read_from_cache_first', 'latency']);
const TRAINER_TYPES = new Set(['schema', 'estimate', 'scenario', 'order']);
const CARD_TYPES = new Set(['qa', 'choice', 'cloze']);
const LEVELS = new Set(['junior', 'middle', 'senior']);
const TRACKS = new Set(['python', 'go', 'frontend', 'fullstack', 'ai']);

const isStr = (v) => typeof v === 'string' && v.trim() !== '';
const isArr = (v) => Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function findRequiresCycle(edges) {
  const adj = new Map();
  for (const e of edges) {
    if (e.type !== 'requires') continue;
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }
  const color = new Map();
  const stack = [];
  let cycle = null;
  const dfs = (v) => {
    color.set(v, 1); stack.push(v);
    for (const w of adj.get(v) || []) {
      if (cycle) return;
      const c = color.get(w) || 0;
      if (c === 1) { cycle = stack.slice(stack.indexOf(w)).concat(w); return; }
      if (c === 0) dfs(w);
    }
    stack.pop(); color.set(v, 2);
  };
  for (const v of adj.keys()) { if (!color.get(v)) dfs(v); if (cycle) break; }
  return cycle;
}

/**
 * Проверяет learning/graph.json, graph.parts, cards, interview-bank, trainers.
 * Возвращает { errors: [], warnings: [], stats: {} }. Отсутствующие файлы - не ошибка.
 */
function checkContent(dir) {
  const errors = [];
  const warnings = [];
  const stats = { nodes: 0, edges: 0, cards: 0, trainers: 0, questions: 0 };
  const rel = (p) => path.relative(dir, p).split(path.sep).join('/');
  const load = (p) => {
    try { return readJson(p); } catch (e) { errors.push(`${rel(p)}: битый JSON - ${e.message}`); return undefined; }
  };

  // граф: graph.json + graph.parts/*.json
  const graphFiles = [];
  const gMain = path.join(dir, 'learning', 'graph.json');
  if (fs.existsSync(gMain)) graphFiles.push(gMain);
  const partsDir = path.join(dir, 'learning', 'graph.parts');
  if (fs.existsSync(partsDir)) {
    for (const f of fs.readdirSync(partsDir).filter(x => x.endsWith('.json')).sort()) graphFiles.push(path.join(partsDir, f));
  }
  const nodeIds = new Set();
  const sectionIds = new Set();
  const allEdges = [];
  const graphs = [];
  for (const f of graphFiles) {
    const g = load(f);
    if (g === undefined) continue;
    if (!g || typeof g !== 'object' || isArr(g)) { errors.push(`${rel(f)}: ожидается объект {version, sections, nodes, edges}`); continue; }
    graphs.push([f, g]);
    for (const s of g.sections || []) if (s && isStr(s.id)) sectionIds.add(s.id);
    for (const n of g.nodes || []) if (n && isStr(n.id)) nodeIds.add(n.id);
  }
  for (const [f, g] of graphs) {
    const r = rel(f);
    if (f === gMain && g.version !== 1) errors.push(`${r}: version должен быть 1`);
    for (const k of ['sections', 'nodes', 'edges']) if (g[k] !== undefined && !isArr(g[k])) errors.push(`${r}: ${k} должен быть массивом`);
    const seenS = new Set();
    for (const s of g.sections || []) {
      if (!s || !isStr(s.id) || !isStr(s.title)) { errors.push(`${r}: секция без id или title: ${JSON.stringify(s)}`); continue; }
      if (seenS.has(s.id)) errors.push(`${r}: секция ${s.id} повторяется`);
      seenS.add(s.id);
      if (s.order !== undefined && !isNum(s.order)) errors.push(`${r}: секция ${s.id}: order не число`);
    }
    const seenN = new Set();
    for (const n of g.nodes || []) {
      if (!n || !isStr(n.id)) { errors.push(`${r}: узел без id: ${JSON.stringify(n).slice(0, 80)}`); continue; }
      const id = n.id;
      if (seenN.has(id)) errors.push(`${r}: узел ${id} повторяется`);
      seenN.add(id);
      stats.nodes++;
      for (const k of ['title', 'section']) if (!isStr(n[k])) errors.push(`${r}: узел ${id}: нет ${k}`);
      if (isStr(n.section) && !sectionIds.has(n.section)) errors.push(`${r}: узел ${id}: секции ${n.section} нет`);
      if (![1, 2, 3].includes(n.turn)) errors.push(`${r}: узел ${id}: turn должен быть 1, 2 или 3`);
      if (n.competencies !== undefined && !isArr(n.competencies)) errors.push(`${r}: узел ${id}: competencies не массив`);
      if (n.days !== undefined && !(isArr(n.days) && n.days.every(isNum))) errors.push(`${r}: узел ${id}: days - массив чисел`);
      for (const k of ['interview_freq', 'est_minutes']) if (n[k] !== undefined && !isNum(n[k])) errors.push(`${r}: узел ${id}: ${k} не число`);
      if (n.summary === undefined) warnings.push(`${r}: узел ${id}: нет summary`);
    }
    for (const e of g.edges || []) {
      if (!e || !isStr(e.from) || !isStr(e.to)) { errors.push(`${r}: ребро без from/to: ${JSON.stringify(e)}`); continue; }
      stats.edges++;
      allEdges.push(e);
      if (!EDGE_TYPES.has(e.type)) errors.push(`${r}: ребро ${e.from}->${e.to}: type ${e.type} не из requires|related|part_of`);
      if (e.from === e.to) errors.push(`${r}: ребро ${e.from}->${e.to} в себя`);
      for (const end of [e.from, e.to]) if (!nodeIds.has(end)) errors.push(`${r}: ребро ${e.from}->${e.to}: узла ${end} нет`);
    }
  }
  const cycle = findRequiresCycle(allEdges);
  if (cycle) errors.push(`цикл по requires: ${cycle.join(' -> ')}`);
  const haveGraph = nodeIds.size > 0;
  const checkNodeRef = (where, id) => {
    if (!haveGraph) return;
    if (!nodeIds.has(id)) errors.push(`${where}: узла ${id} нет в графе`);
  };

  // карточки
  const cardsDir = path.join(dir, 'learning', 'cards');
  const cardIds = new Set();
  if (fs.existsSync(cardsDir)) {
    for (const f of fs.readdirSync(cardsDir).filter(x => x.endsWith('.json')).sort()) {
      const p = path.join(cardsDir, f);
      const arr = load(p);
      if (arr === undefined) continue;
      const r = rel(p);
      if (!isArr(arr)) { errors.push(`${r}: ожидается массив карточек`); continue; }
      for (const c of arr) {
        if (!c || !isStr(c.id)) { errors.push(`${r}: карточка без id`); continue; }
        const w = `${r}: ${c.id}`;
        stats.cards++;
        if (cardIds.has(c.id)) errors.push(`${w}: id повторяется`);
        cardIds.add(c.id);
        if (!isStr(c.node)) errors.push(`${w}: нет node`); else checkNodeRef(w, c.node);
        if (!isStr(c.front)) errors.push(`${w}: нет front`);
        if (!CARD_TYPES.has(c.type)) { errors.push(`${w}: type ${c.type} не из qa|choice|cloze`); continue; }
        if (c.type === 'qa' && !isStr(c.back)) errors.push(`${w}: qa без back`);
        if (c.type === 'choice') {
          if (!isArr(c.choices) || c.choices.length < 2) errors.push(`${w}: choice без choices (нужно >= 2)`);
          else if (!Number.isInteger(c.answer) || c.answer < 0 || c.answer >= c.choices.length) errors.push(`${w}: answer вне choices`);
        }
        if (c.type === 'cloze' && !/\{\{c\d+::[^}]+\}\}/.test(c.front || '')) errors.push(`${w}: cloze без {{c1::...}} во front`);
        if (c.tags !== undefined && !isArr(c.tags)) errors.push(`${w}: tags не массив`);
      }
    }
  }

  // банк вопросов собеса
  const bank = path.join(dir, 'learning', 'interview-bank.json');
  if (fs.existsSync(bank)) {
    const arr = load(bank);
    const r = rel(bank);
    if (arr !== undefined && !isArr(arr)) errors.push(`${r}: ожидается массив`);
    const seen = new Set();
    for (const q of isArr(arr) ? arr : []) {
      if (!q || !isStr(q.id)) { errors.push(`${r}: вопрос без id`); continue; }
      const w = `${r}: ${q.id}`;
      stats.questions++;
      if (seen.has(q.id)) errors.push(`${w}: id повторяется`);
      seen.add(q.id);
      if (!isStr(q.question)) errors.push(`${w}: нет question`);
      if (!isStr(q.node)) errors.push(`${w}: нет node`); else checkNodeRef(w, q.node);
      if (!LEVELS.has(q.level)) errors.push(`${w}: level не из junior|middle|senior`);
      if (q.freq !== undefined && !isNum(q.freq)) errors.push(`${w}: freq не число`);
      if (q.tracks !== undefined && !(isArr(q.tracks) && q.tracks.every(t => TRACKS.has(t)))) errors.push(`${w}: tracks вне ${[...TRACKS].join('|')}`);
      for (const k of ['answer_outline', 'followups', 'red_flags']) if (q[k] !== undefined && !isArr(q[k])) errors.push(`${w}: ${k} не массив`);
    }
  }

  // тренажёры
  const trDir = path.join(dir, 'trainers');
  const trIds = new Set();
  if (fs.existsSync(trDir)) {
    for (const f of fs.readdirSync(trDir).filter(x => x.endsWith('.json')).sort()) {
      const p = path.join(trDir, f);
      const data = load(p);
      if (data === undefined) continue;
      const r = rel(p);
      for (const t of isArr(data) ? data : [data]) {
        if (!t || !isStr(t.id)) { errors.push(`${r}: тренажёр без id`); continue; }
        const w = `${r}: ${t.id}`;
        stats.trainers++;
        if (trIds.has(t.id)) errors.push(`${w}: id повторяется`);
        trIds.add(t.id);
        if (!isStr(t.title)) errors.push(`${w}: нет title`);
        if (!isArr(t.nodes) || t.nodes.length === 0) errors.push(`${w}: nodes - непустой массив`);
        else for (const n of t.nodes) checkNodeRef(w, n);
        if (t.turn !== undefined && ![1, 2, 3].includes(t.turn)) errors.push(`${w}: turn должен быть 1, 2 или 3`);
        if (!TRAINER_TYPES.has(t.type)) { errors.push(`${w}: type ${t.type} не из schema|estimate|scenario|order`); continue; }
        if (t.type === 'schema') {
          if (!isStr(t.brief)) errors.push(`${w}: нет brief`);
          if (!isArr(t.palette) || !t.palette.length) errors.push(`${w}: нет palette`);
          else for (const c of t.palette) if (!COMPONENT_TYPES.has(c)) errors.push(`${w}: компонента ${c} нет в каталоге`);
          if (!isArr(t.rules)) errors.push(`${w}: rules - массив`);
          for (const rule of isArr(t.rules) ? t.rules : []) {
            if (!rule || !isStr(rule.id)) { errors.push(`${w}: правило без id`); continue; }
            if (!RULE_KINDS.has(rule.kind)) errors.push(`${w}: правило ${rule.id}: kind ${rule.kind} неизвестен`);
            if (!isStr(rule.message)) errors.push(`${w}: правило ${rule.id}: нет message`);
            const pr = rule.params || {};
            for (const k of ['type', 'from_type', 'to_type', 'via_type']) if (pr[k] !== undefined && !COMPONENT_TYPES.has(pr[k])) errors.push(`${w}: правило ${rule.id}: ${k}=${pr[k]} нет в каталоге`);
            if (pr.protocol !== undefined && !PROTOCOLS.has(pr.protocol)) errors.push(`${w}: правило ${rule.id}: протокола ${pr.protocol} нет`);
            if (rule.kind === 'latency') {
              const f = (k) => (rule[k] !== undefined ? rule[k] : pr[k]);
              const max = f('max_ms') !== undefined ? f('max_ms') : f('p99_ms');
              if (max !== undefined && !(isNum(max) && max > 0)) errors.push(`${w}: правило ${rule.id}: max_ms - число > 0`);
              if (f('path') !== undefined && !['read', 'write'].includes(f('path'))) errors.push(`${w}: правило ${rule.id}: path - read или write`);
              if (f('from_turn') !== undefined && ![1, 2, 3].includes(f('from_turn'))) errors.push(`${w}: правило ${rule.id}: from_turn - 1, 2 или 3`);
            }
          }
          const ref = t.reference;
          if (!ref || !isArr(ref.nodes) || !isArr(ref.edges)) errors.push(`${w}: reference - {nodes, edges}`);
          else {
            const rn = new Set();
            for (const n of ref.nodes) {
              if (!n || !isStr(n.id)) { errors.push(`${w}: reference: узел без id`); continue; }
              rn.add(n.id);
              if (!COMPONENT_TYPES.has(n.type)) errors.push(`${w}: reference: тип ${n.type} нет в каталоге`);
            }
            for (const e of ref.edges) {
              if (!e || !rn.has(e.from) || !rn.has(e.to)) errors.push(`${w}: reference: ребро ${e && e.from}->${e && e.to} на несуществующий узел`);
              if (e && e.protocol !== undefined && !PROTOCOLS.has(e.protocol)) errors.push(`${w}: reference: протокола ${e.protocol} нет`);
            }
          }
        }
        if (t.type === 'estimate') {
          if (!isArr(t.questions) || !t.questions.length) errors.push(`${w}: нет questions`);
          for (const q of isArr(t.questions) ? t.questions : []) {
            if (!q || !isStr(q.ask) || !isNum(q.answer)) errors.push(`${w}: вопрос без ask или числового answer`);
            else if (q.tolerance !== undefined && !(isNum(q.tolerance) && q.tolerance >= 0)) errors.push(`${w}: «${q.ask}»: tolerance не число >= 0`);
          }
        }
        if (t.type === 'scenario') {
          if (!isArr(t.steps) || !t.steps.length) errors.push(`${w}: нет steps`);
          (isArr(t.steps) ? t.steps : []).forEach((s, i) => {
            if (!s || !isStr(s.situation) || !isArr(s.options) || s.options.length < 2) { errors.push(`${w}: шаг ${i + 1}: нужны situation и >= 2 options`); return; }
            if (!s.options.some(o => o && o.correct === true)) errors.push(`${w}: шаг ${i + 1}: нет верного варианта`);
            if (s.options.some(o => !o || !isStr(o.text))) errors.push(`${w}: шаг ${i + 1}: вариант без text`);
          });
        }
        if (t.type === 'order') {
          if (!isArr(t.items) || t.items.length < 2) errors.push(`${w}: items - массив из >= 2 шагов`);
        }
      }
    }
  }

  if (!haveGraph && (stats.cards || stats.trainers || stats.questions)) {
    warnings.push('графа нет: ссылки node в карточках, тренажёрах и вопросах не проверены');
  }
  return { errors, warnings, stats };
}

// ── раскладка ядра ────────────────────────────────────────
function copyCore(repo, targetDir, m, { dryRun = false } = {}) {
  for (const entry of m.core.copy) {
    const src = path.join(repo, entry.from);
    const dst = path.join(targetDir, entry.to);
    if (!fs.existsSync(src)) {
      if (!entry.optional) warn(`нет источника ядра ${entry.from}`);
      continue;
    }
    if (dryRun) { log(`  ${C.dim}обновил бы:${C.reset} ${entry.to}`); continue; }
    if (entry.clean) fs.rmSync(dst, { recursive: true, force: true });
    copyRecursive(src, dst, { overwrite: true });
    ok(`ядро: ${entry.to}`);
  }
}

// ── команда: init ─────────────────────────────────────────
function cmdInit(args) {
  const name = args._[0];
  const domain = args.domain;
  const lang = args.lang || 'русский';

  if (!name || !domain) {
    die('Использование: recall init <name> --domain "Название области" [--lang русский] [--research]');
  }
  const repo = resolveRepo(args, 'init');

  const targetDir = path.resolve(process.cwd(), name);
  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
    die(`Папка ${targetDir} уже существует и не пуста. Выбери другое имя или очисти её.`);
  }

  const placeholders = {
    DOMAIN_NAME: domain,
    DOMAIN_SLUG: slugify(domain),
    LANGUAGE: lang,
    LEVEL_1_TITLE: 'Новичок',
  };
  const transform = makeTransform(placeholders);
  const m = readManifest(repo);

  head(`Создаю обучалку «${name}» по области «${domain}»`);

  // 1. Ядро (core) - копируется как есть
  copyCore(repo, targetDir, m);

  // 2. Шаблоны домена (template) - с подстановкой плейсхолдеров
  for (const { from, to } of (m.template.render || [])) {
    const src = path.join(repo, from);
    const dst = path.join(targetDir, to);
    if (fs.existsSync(src)) { copyRecursive(src, dst, { overwrite: true, transform }); ok(`шаблон: ${to}`); }
  }
  for (const dir of (m.template.mkdir || [])) {
    fs.mkdirSync(path.join(targetDir, dir), { recursive: true });
    fs.writeFileSync(path.join(targetDir, dir, '.gitkeep'), '');
  }

  // 3. Состояние ученика (generated) - пустое из схем
  for (const { from, to } of m.generated.copy) {
    const src = path.join(repo, from);
    const dst = path.join(targetDir, to);
    if (fs.existsSync(src)) { copyRecursive(src, dst, { overwrite: true, transform }); }
  }
  ok('состояние ученика (progress/)');

  // 4. Маркер версии ядра
  fs.writeFileSync(path.join(targetDir, '.recall.json'), JSON.stringify({
    core_version: m.version, domain, domain_slug: slugify(domain), lang,
    agents: ['claude-code', 'codex'], created: '(stamp on commit)',
  }, null, 2) + '\n');

  // 5. Codex: зеркало скиллов, агенты, AGENTS.md
  syncCodex(targetDir);

  head('Готово');
  log(`Обучалка создана: ${C.bold}${targetDir}${C.reset}`);
  log('\nДальше:');
  log(`  1. ${C.dim}cd ${name}${C.reset}`);
  if (args.research) {
    log('  2. Research по домену запущу сейчас (флаг --research)...');
    cmdResearch({ domain, dir: targetDir, _: [] });
  } else {
    log(`  2. ${C.cyan}node recall-core/bin/recall.js research --domain "${domain}"${C.reset} - research-бриф области (опц.)`);
  }
  log('  3. Наполни контентные скиллы области в .claude/skills/ и learning/curriculum.json, потом recall sync');
  log(`  4. Открой папку в Claude Code (${C.cyan}/onboarding${C.reset}) или в Codex (${C.cyan}$onboarding${C.reset})`);
  log(`  5. Веб: ${C.cyan}node recall-core/bin/recall.js serve${C.reset} -> http://localhost:4317`);
}

// ── команда: update ───────────────────────────────────────
function cmdUpdate(args) {
  const dir = resolveDir(args);
  const marker = path.join(dir, '.recall.json');
  if (!fs.existsSync(marker)) {
    die(`${dir} не выглядит как recall-обучалка (нет .recall.json). Запускай из её папки или укажи --dir.`);
  }
  const repo = resolveRepo(args, 'update');
  const dryRun = !!args['dry-run'];
  const m = readManifest(repo);

  head(`Обновляю ядро в ${dir}${dryRun ? ' (dry-run)' : ''}`);
  warn('Перезаписываются только файлы ядра и копии для Codex. CLAUDE.md, доменные файлы и progress/ не трогаются.');

  copyCore(repo, dir, m, { dryRun });

  if (dryRun) {
    log(`  ${C.dim}пересобрал бы:${C.reset} .agents/skills, .codex/agents, AGENTS.md`);
  } else {
    syncCodex(dir);
    const meta = readJson(marker);
    meta.core_version = m.version;
    meta.agents = ['claude-code', 'codex'];
    fs.writeFileSync(marker, JSON.stringify(meta, null, 2) + '\n');
  }
  head(dryRun ? 'Dry-run завершён (ничего не записано)' : 'Ядро обновлено');
  if (!dryRun) log('Доменные скиллы, curriculum, research и прогресс ученика сохранены без изменений.');
}

// ── команда: sync ─────────────────────────────────────────
function cmdSync(args) {
  const dir = resolveDir(args);
  if (!fs.existsSync(path.join(dir, '.recall.json'))) die(`${dir}: нет .recall.json - это не recall-обучалка.`);
  head(`Пересобираю копии для Codex в ${dir}`);
  syncCodex(dir);
  log(`${C.dim}Codex читает AGENTS.md при запуске - перезапусти его, если он открыт.${C.reset}`);
}

// ── команда: research ─────────────────────────────────────
function cmdResearch(args) {
  const domain = args.domain;
  const dir = args.dir ? path.resolve(process.cwd(), args.dir) : resolveDir(args);
  if (!domain) die('Использование: recall research --domain "Название области"');
  head(`Research-задание по области «${domain}»`);
  warn('CLI не вызывает LLM. Он пишет задание, которое выполняет агент (Claude Code или Codex).');

  const briefPath = path.join(dir, 'domain-research', 'RESEARCH-BRIEF.md');
  fs.mkdirSync(path.dirname(briefPath), { recursive: true });
  fs.writeFileSync(briefPath, researchBrief(domain));
  ok(`Создан бриф: ${path.relative(process.cwd(), briefPath) || briefPath}`);
  log('\nЧтобы запустить research:');
  log(`  Открой обучалку в ${C.cyan}Claude Code${C.reset} или ${C.cyan}Codex${C.reset} и скажи:`);
  log(`  ${C.dim}«Проведи deep research по брифу domain-research/RESEARCH-BRIEF.md»${C.reset}`);
  log('\nАгент разложит область на канон тем, уровни, типовые задачи и компетенции.');
  log('Результат ляжет в domain-research/ и станет основой curriculum.');
}

function researchBrief(domain) {
  return `# Research-бриф: ${domain}

> Сгенерирован \`recall research\`. Задание для deep research по области «${domain}»:
> собрать основу обучалки - канон тем, уровни, задачи, компетенции.
> Запуск: открой обучалку в Claude Code или Codex и попроси выполнить этот бриф.

## Что нужно собрать

### 1. Канон знаний области
Ключевые книги, ресурсы и авторитеты по «${domain}» с реальными оглавлениями. Что считается must-know.

### 2. Темы по уровням сложности
Полный список тем от нуля к продвинутому, по уровням. Для каждой - 1-2 строки сути.
Это скелет спирального curriculum (learning/curriculum.json).

### 3. Типовые задачи и упражнения
15-20 практических задач от простых к сложным, с концепциями, которые каждая тренирует.
Это банк challenges/.

### 4. Компетенции для BKT
8-12 наблюдаемых компетенций области (что отличает новичка от мастера). Для каждой - сигналы
применения и неприменения в работе ученика. Это competencies.json (движок diagnostics).
Компетенция должна быть видна по рассуждению или артефактам ученика, а не по тесту.

### 5. Педагогическая специфика области
- Есть ли «единственно верный ответ» или область про trade-offs? (влияет на feedback)
- Что тренируется drill'ом (факты для повторения), что - разбором (worked examples)?
- Типичные ошибки новичков (для stealth-диагностики).
- Wow-эффект для Discovery (что показать в первые минуты).

## Формат результата
Markdown-файлы в \`domain-research/\`:
- \`canon.md\` - книги, темы по уровням
- \`challenges.md\` - банк задач
- \`competencies.md\` - компетенции и сигналы для BKT
- \`pedagogy.md\` - специфика обучения области

## После research
На основе \`domain-research/\` заполни:
- \`learning/curriculum.json\` (витки спирали)
- \`progress/competencies.json\` и \`scaffolding_level.json\` (ключи-компетенции)
- контентные скиллы области в \`.claude/skills/\`
- доменную часть \`CLAUDE.md\`
- затем \`node recall-core/bin/recall.js sync\` - копии для Codex и AGENTS.md
`;
}

// ── команда: doctor ───────────────────────────────────────
function cmdDoctor(args) {
  const dir = resolveDir(args);
  head(`Проверка обучалки: ${dir}`);
  let problems = 0;
  const bad = (m) => { err(m); problems++; };

  const marker = path.join(dir, '.recall.json');
  if (fs.existsSync(marker)) ok('.recall.json найден');
  else { warn('.recall.json не найден - это не recall-обучалка или старая версия'); problems++; }

  // Node
  if (!nodeVersionOk()) bad(`Node ${process.versions.node} < ${MIN_NODE.join('.')}: веб и state требуют node:sqlite`);
  else if (!sqliteAvailable()) bad(`Node ${process.versions.node}: node:sqlite не грузится без флага - нужен Node >= 22.13 или --experimental-sqlite`);
  else ok(`Node ${process.versions.node}, node:sqlite доступен`);

  // JSON-валидность состояния
  const progressDir = path.join(dir, 'progress');
  if (fs.existsSync(progressDir)) {
    let n = 0;
    for (const f of fs.readdirSync(progressDir).filter(x => x.endsWith('.json'))) {
      try { readJson(path.join(progressDir, f)); n++; } catch { bad(`progress/${f} - битый JSON`); }
    }
    ok(`progress/: ${n} JSON валидны`);
  } else bad('нет папки progress/');

  // скиллы Claude Code
  const skillsDir = path.join(dir, '.claude', 'skills');
  if (fs.existsSync(skillsDir)) {
    const skills = fs.readdirSync(skillsDir).filter(s => fs.existsSync(path.join(skillsDir, s, 'SKILL.md')));
    ok(`${skills.length} скиллов с SKILL.md`);
    if (!skills.includes('onboarding')) bad('нет скилла onboarding (ядро)');
    if (!skills.includes('feedback')) bad('нет скилла feedback (ядро)');
    for (const s of skills) {
      const { data } = parseFrontmatter(fs.readFileSync(path.join(skillsDir, s, 'SKILL.md'), 'utf8'));
      if (!data || !data.name || !data.description) { bad(`скилл ${s}: frontmatter без name или description`); continue; }
      if (data.name !== s && !s.startsWith('_')) warn(`скилл ${s}: name «${data.name}» не совпадает с папкой - Codex покажет «${data.name}»`);
      if (data.description.length > CODEX_DESC_LIMIT) warn(`скилл ${s}: description ${data.description.length} символов > ${CODEX_DESC_LIMIT} - Codex может обрезать`);
    }
  } else bad('нет .claude/skills/');

  // Claude Code и Codex
  const parity = checkCodexParity(dir);
  if (parity.problems.length === 0) ok(`Codex: паритет скиллов (${parity.skills}), агентов (${parity.agents}), AGENTS.md свежий`);
  for (const p of parity.problems) bad(`Codex: ${p} - запусти recall sync`);
  for (const w of parity.warnings) warn(w);

  // CLI и приложение в обучалке
  if (fs.existsSync(path.join(dir, 'recall-core', 'bin', 'recall.js'))) ok('recall-core/bin/recall.js на месте');
  else bad('нет recall-core/bin/recall.js - запусти update из репо recall');
  const appFiles = ['server.js', 'lib/state.js', 'term.js'];
  const missingApp = appFiles.filter(f => !fs.existsSync(path.join(dir, 'recall-core', 'app', f)));
  if (missingApp.length === 0) ok('recall-core/app: веб, state и тренажёр на месте');
  else warn(`recall-core/app: нет ${missingApp.join(', ')} - serve/state/train недоступны до update`);

  // незаполненные плейсхолдеры
  const claudeMd = path.join(dir, 'CLAUDE.md');
  if (fs.existsSync(claudeMd)) {
    const c = fs.readFileSync(claudeMd, 'utf8');
    if (c.includes('{{')) bad('CLAUDE.md содержит незаполненные {{плейсхолдеры}}');
    else ok('CLAUDE.md без незаполненных плейсхолдеров');
  }

  // контент по форматам договора
  const content = checkContent(dir);
  const s = content.stats;
  if (content.errors.length === 0) ok(`контент: узлов ${s.nodes}, рёбер ${s.edges}, карточек ${s.cards}, тренажёров ${s.trainers}, вопросов ${s.questions}`);
  const MAX_SHOW = 30;
  content.errors.slice(0, MAX_SHOW).forEach(e => err(`контент: ${e}`));
  if (content.errors.length > MAX_SHOW) err(`контент: ещё ${content.errors.length - MAX_SHOW} ошибок`);
  problems += content.errors.length;
  const summaryWarns = content.warnings.filter(w => !/нет summary/.test(w));
  const noSummary = content.warnings.length - summaryWarns.length;
  summaryWarns.forEach(w => warn(`контент: ${w}`));
  if (noSummary) warn(`контент: ${noSummary} узлов без summary`);

  head(problems === 0 ? 'Всё в порядке' : `Найдено замечаний: ${problems}`);
  if (problems) process.exitCode = 1;
}

// ── команды приложения: serve, state, train ──────────────
function appDirFor(dir) {
  const inLearner = path.join(dir, 'recall-core', 'app');
  if (fs.existsSync(inLearner)) return inLearner;
  if (REPO_ROOT && fs.existsSync(path.join(REPO_ROOT, 'core', 'app'))) return path.join(REPO_ROOT, 'core', 'app');
  return inLearner;
}

function requireApp(dir, relFile, what) {
  const p = path.join(appDirFor(dir), relFile);
  if (!fs.existsSync(p)) {
    die(`${what} недоступен: нет ${p}. Обнови ядро: node <путь к recall>/bin/recall.js update --dir ${dir}`);
  }
  if (!nodeVersionOk() || !sqliteAvailable()) {
    die(`${what} требует Node >= ${MIN_NODE.join('.')} с node:sqlite (сейчас ${process.versions.node}).`);
  }
  return require(p);
}

/** Убирает --dir X из сырых аргументов, остальное отдаёт приложению как есть. */
function stripDir(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') { i++; continue; }
    if (argv[i].startsWith('--dir=')) continue;
    out.push(argv[i]);
  }
  return out;
}

async function cmdServe(args) {
  const dir = resolveDir(args);
  const port = args.port && args.port !== true ? Number(args.port) : 4317;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) die(`порт ${args.port} не число 1-65535`);
  const app = requireApp(dir, 'server.js', 'Веб-интерфейс');
  if (typeof app.start !== 'function') die('recall-core/app/server.js не экспортирует start({dir, port})');
  await app.start({ dir, port });
}

async function cmdState(rawArgv) {
  const args = parseArgs(rawArgv);
  const dir = resolveDir(args);
  const st = requireApp(dir, 'lib/state.js', 'state');
  if (typeof st.cli !== 'function') die('recall-core/app/lib/state.js не экспортирует cli(argv, {dir})');
  const out = await st.cli(stripDir(rawArgv), { dir });
  if (out !== undefined) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

async function cmdTrain(args) {
  const dir = resolveDir(args);
  const term = requireApp(dir, 'term.js', 'Терминальный тренажёр');
  if (typeof term.run !== 'function') die('recall-core/app/term.js не экспортирует run({dir})');
  await term.run({ dir });
}

// ── роутер ────────────────────────────────────────────────
function help() {
  head('recall - фреймворк AI-обучалок для Claude Code и Codex');
  log(`
${C.bold}Создать и обновить (из репо recall):${C.reset}
  ${C.cyan}recall init <name> --domain "Область"${C.reset}   создать обучалку
       [--lang русский] [--research]
  ${C.cyan}recall update [--dir .] [--dry-run]${C.reset}      докатить ядро (из обучалки: --from <репо recall>)

${C.bold}В обучалке (node recall-core/bin/recall.js ...):${C.reset}
  ${C.cyan}sync [--dir .]${C.reset}                     копии для Codex: .agents/skills, .codex/agents, AGENTS.md
  ${C.cyan}doctor [--dir .]${C.reset}                   проверить обучалку, паритет Claude/Codex и контент
  ${C.cyan}serve [--port 4317] [--dir .]${C.reset}      веб-интерфейс
  ${C.cyan}state <subcmd> ... [--dir .]${C.reset}       состояние для агентов (JSON)
  ${C.cyan}train [--dir .]${C.reset}                    терминальный тренажёр
  ${C.cyan}research --domain "Область"${C.reset}        research-бриф области
  ${C.cyan}version${C.reset}

${C.dim}Ядро (психология обучения) + домен (контент и research) = обучалка.
Ученик объясняет -> наставник дозадаёт вопросы, закрывая пробелы -> результат повторяется.${C.reset}
`);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const rest = argv.slice(1);
  const args = parseArgs(rest);

  switch (cmd) {
    case 'init': return cmdInit(args);
    case 'update': return cmdUpdate(args);
    case 'sync': return cmdSync(args);
    case 'research': return cmdResearch(args);
    case 'doctor': return cmdDoctor(args);
    case 'serve': return cmdServe(args);
    case 'state': return cmdState(rest);
    case 'train': return cmdTrain(args);
    case 'version': case '--version': case '-v':
      return log(`recall ${readManifest(REPO_ROOT).version}`);
    default: return help();
  }
}

module.exports = {
  parseFrontmatter, agentMdToToml, buildAgentsMd, syncCodex, checkCodexParity,
  checkContent, findRequiresCycle, codexAgentName, parseArgs, expectedSkillMirror,
};

if (require.main === module) {
  main().catch((e) => { err(e && e.stack ? e.stack : String(e)); process.exit(1); });
}
