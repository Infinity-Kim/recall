#!/usr/bin/env node
/**
 * validate.js — проверка целостности ядра recall.
 * Запускается в CI и локально (npm run validate). Без внешних зависимостей.
 *
 * Проверяет:
 *  1. Все JSON валидны.
 *  2. У каждого скилла есть SKILL.md с корректным frontmatter (name, description).
 *  3. DOMAIN:examples маркеры сбалансированы (каждый открыт и закрыт).
 *  4. Нет «протёкшего» доменного контента в ядро (хардкод System Design вне маркеров).
 *  5. Манифест core-files.json ссылается на существующие пути.
 *  6. CLI запускается и команда help/version работает.
 *  7. init создаёт обучалку для Claude Code и Codex, doctor зелёный, установленный CLI работает.
 *  9. Ядро нейтрально к агенту: нет инструкций, которые работают только в Claude Code.
 *  8. Паритет Claude/Codex: sync, устаревший AGENTS.md, агенты TOML.
 * 10. Проверки контента doctor: граф, карточки, тренажёры на фикстурах.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let errors = 0;
let checks = 0;

const C = { green: '\x1b[32m', red: '\x1b[31m', yellow: '\x1b[33m', dim: '\x1b[2m', reset: '\x1b[0m', bold: '\x1b[1m' };
const pass = (m) => { checks++; console.log(`${C.green}✓${C.reset} ${m}`); };
const fail = (m) => { checks++; errors++; console.log(`${C.red}✗${C.reset} ${m}`); };
const head = (m) => console.log(`\n${C.bold}${m}${C.reset}`);

function walk(dir, filterExt) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, filterExt));
    else if (!filterExt || full.endsWith(filterExt)) out.push(full);
  }
  return out;
}

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

// ── 1. JSON валидность ────────────────────────────────────
head('1. JSON-файлы');
for (const f of walk(ROOT, '.json')) {
  if (rel(f).startsWith('node_modules')) continue;
  try { JSON.parse(fs.readFileSync(f, 'utf8')); pass(`валиден: ${rel(f)}`); }
  catch (e) { fail(`битый JSON: ${rel(f)} — ${e.message}`); }
}

// ── 2. Frontmatter скиллов ────────────────────────────────
head('2. Frontmatter скиллов');
const skillsDir = path.join(ROOT, 'core', 'skills');
const skillDirs = fs.existsSync(skillsDir)
  ? fs.readdirSync(skillsDir).filter(d => fs.statSync(path.join(skillsDir, d)).isDirectory())
  : [];
if (skillDirs.length === 0) fail('не найдено ни одного скилла в core/skills/');
for (const skill of skillDirs) {
  const sk = path.join(skillsDir, skill, 'SKILL.md');
  if (!fs.existsSync(sk)) { fail(`${skill}: нет SKILL.md`); continue; }
  const text = fs.readFileSync(sk, 'utf8');
  const fm = text.match(/^---\n([\s\S]*?)\n---/);
  if (!fm) { fail(`${skill}: нет YAML frontmatter`); continue; }
  const body = fm[1];
  const hasName = /\bname:\s*\S/.test(body);
  const hasDesc = /\bdescription:\s*\S/.test(body) || /\bdescription:\s*>/.test(body);
  if (hasName && hasDesc) pass(`${skill}: frontmatter ок`);
  else fail(`${skill}: frontmatter без ${!hasName ? 'name ' : ''}${!hasDesc ? 'description' : ''}`);
}

// ── 3. Баланс DOMAIN-маркеров ─────────────────────────────
head('3. DOMAIN:examples маркеры');
for (const f of walk(path.join(ROOT, 'core'), '.md')) {
  const text = fs.readFileSync(f, 'utf8');
  // открывающий: <!-- DOMAIN:examples ...-->   закрывающий: <!-- /DOMAIN:examples -->
  const allOpen = (text.match(/<!--\s*DOMAIN:examples/gi) || []).length;
  const allClose = (text.match(/<!--\s*\/DOMAIN:examples/gi) || []).length;
  // вычитаем упоминания маркеров в прозе (строки, где есть и текст-описание) — грубо: где в одной строке и open и слово "маркер"/"обёрнут"
  if (allOpen === allClose) {
    if (allOpen > 0) pass(`${rel(f)}: ${allOpen} маркер(ов) сбалансированы`);
  } else {
    // мягкая проверка: возможно, в прозе есть упоминание `<!-- DOMAIN:examples -->` как пример
    const proseRefs = (text.match(/`<!--\s*DOMAIN:examples\s*-->`/gi) || []).length;
    if (allOpen - proseRefs === allClose) {
      pass(`${rel(f)}: ${allClose} маркер(ов) сбалансированы (${proseRefs} упоминание в прозе)`);
    } else {
      fail(`${rel(f)}: маркеры не сбалансированы (открытий ${allOpen}, закрытий ${allClose})`);
    }
  }
}

// ── 4. Доменное загрязнение ядра ──────────────────────────
head('4. Чистота ядра от доменного контента');
const HARD = /System Design|\bшардинг\b|\bsd_competencies\b|\bsd-diagnostics\b|\bcode-reviewer\b|URL shortener|rate limiter/i;
let leak = 0;
for (const f of walk(path.join(ROOT, 'core', 'skills'), '.md').concat(walk(path.join(ROOT, 'core', 'agents'), '.md'))) {
  let text = fs.readFileSync(f, 'utf8');
  // вырезаем DOMAIN-блоки
  text = text.replace(/<!--\s*DOMAIN:examples[\s\S]*?<!--\s*\/DOMAIN:examples\s*-->/gi, '');
  // вырезаем строки, где маркер упомянут в прозе
  text = text.split('\n').filter(l => !/DOMAIN:examples/.test(l)).join('\n');
  const m = text.match(HARD);
  if (m) { fail(`${rel(f)}: доменная утечка «${m[0]}»`); leak++; }
}
if (leak === 0) pass('доменного контента вне маркеров не найдено');

// ── 5. Манифест путей ─────────────────────────────────────
head('5. Манифест core-files.json');
try {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'core-files.json'), 'utf8'));
  const all = [...(m.core?.copy || []), ...(m.template?.render || []), ...(m.generated?.copy || [])];
  for (const { from, optional } of all) {
    if (fs.existsSync(path.join(ROOT, from))) pass(`источник существует: ${from}`);
    else if (optional) pass(`опциональный источник пока не создан: ${from}`);
    else fail(`источник не найден: ${from}`);
  }
  const tos = (m.core?.copy || []).map(e => e.to);
  for (const need of ['.claude/skills', 'recall-core/bin/recall.js', 'recall-core/bin/core-files.json', 'recall-core/app']) {
    if (tos.includes(need)) pass(`манифест раскладывает ${need}`);
    else fail(`манифест не раскладывает ${need}`);
  }
  if (m.codex?.skills_mirror?.to === '.agents/skills' && m.codex?.agents_md?.to === 'AGENTS.md') pass('манифест: раздел codex описан');
  else fail('манифест: нет раздела codex (skills_mirror -> .agents/skills, agents_md -> AGENTS.md)');
} catch (e) { fail(`core-files.json: ${e.message}`); }

// ── 6. CLI работает ───────────────────────────────────────
head('6. CLI recall');
try {
  const out = execFileSync('node', [path.join(ROOT, 'bin', 'recall.js'), 'version'], { encoding: 'utf8' });
  if (/recall\s+\d/.test(out)) pass(`recall version → ${out.trim()}`);
  else fail(`recall version вернул неожиданное: ${out.trim()}`);
} catch (e) { fail(`CLI не запускается: ${e.message}`); }

// ── 7. Smoke-тест: init создаёт рабочую обучалку ──────────
head('7. Smoke-тест init');
const tmp = path.join(require('os').tmpdir(), `recall-ci-${process.pid}`);
try {
  fs.mkdirSync(tmp, { recursive: true });
  execFileSync('node', [path.join(ROOT, 'bin', 'recall.js'), 'init', 'smoke', '--domain', 'Тестовая область'],
    { cwd: tmp, encoding: 'utf8', stdio: 'pipe' });
  const built = path.join(tmp, 'smoke');
  // ключевые артефакты на месте
  const must = ['.claude/skills/onboarding/SKILL.md', '.claude/skills/feedback/SKILL.md',
    'progress/profile.json', 'CLAUDE.md', 'learning/curriculum.json', '.recall.json',
    '.agents/skills/onboarding/SKILL.md', '.agents/skills/feedback/SKILL.md', 'AGENTS.md',
    '.codex/agents/work_reviewer.toml', '.codex/agents/quiz_master.toml',
    '.claude/agents/work-reviewer.md', 'recall-core/bin/recall.js', 'recall-core/bin/core-files.json',
    'recall-core/CLAUDE.core.md'];
  let okBuild = true;
  for (const p of must) if (!fs.existsSync(path.join(built, p))) { fail(`init: нет ${p}`); okBuild = false; }
  // плейсхолдеры подставлены
  const claudeMd = fs.readFileSync(path.join(built, 'CLAUDE.md'), 'utf8');
  if (claudeMd.includes('{{DOMAIN_NAME}}')) { fail('init: {{DOMAIN_NAME}} не подставлен в CLAUDE.md'); okBuild = false; }
  if (claudeMd.includes('Тестовая область')) pass('init: домен подставлен в CLAUDE.md');
  else { fail('init: домен не найден в CLAUDE.md'); okBuild = false; }
  // doctor зелёный
  const doctorOut = execFileSync('node', [path.join(ROOT, 'bin', 'recall.js'), 'doctor'],
    { cwd: built, encoding: 'utf8', stdio: 'pipe' });
  if (/Всё в порядке/.test(doctorOut)) pass('init: doctor зелёный');
  else { fail('init: doctor нашёл проблемы'); okBuild = false; }
  // установленный CLI работает без репо recall рядом
  const installed = path.join(built, 'recall-core', 'bin', 'recall.js');
  const instOut = execFileSync('node', [installed, 'doctor'], { cwd: path.join(built, 'progress'), encoding: 'utf8', stdio: 'pipe' });
  if (/Всё в порядке/.test(instOut)) pass('init: recall-core/bin/recall.js doctor зелёный (папка найдена вверх от cwd)');
  else { fail('init: установленный CLI doctor нашёл проблемы'); okBuild = false; }
  try {
    execFileSync('node', [installed, 'update'], { cwd: built, encoding: 'utf8', stdio: 'pipe' });
    fail('init: установленный update без --from должен падать');
  } catch (e) {
    if (/репо recall/.test(String(e.stdout))) pass('init: update из обучалки без --from - понятная ошибка');
    else fail(`init: update без --from - неожиданный вывод: ${e.stdout}`);
  }
  // команды приложения: без app-файлов - понятная ошибка
  const noApp = path.join(tmp, 'noapp');
  fs.cpSync(built, noApp, { recursive: true });
  fs.rmSync(path.join(noApp, 'recall-core', 'app'), { recursive: true, force: true });
  for (const [cmd, file] of [['state', 'lib/state.js'], ['train', 'term.js'], ['serve', 'server.js']]) {
    try {
      execFileSync('node', [path.join(noApp, 'recall-core', 'bin', 'recall.js'), cmd, '--dir', noApp], { encoding: 'utf8', stdio: 'pipe', timeout: 10000 });
      fail(`${cmd} без app-файлов должен падать`);
    } catch (e) {
      if (String(e.stdout).includes(file)) pass(`${cmd} без ${file}: понятная ошибка`);
      else fail(`${cmd} без ${file}: неожиданный вывод ${e.stdout}`);
    }
  }
  if (okBuild) pass('init: все ключевые артефакты на месте');

  // ── 8. Паритет Claude/Codex ───────────────────────────────
  head('8. Паритет Claude Code и Codex');
  const lib = require(path.join(ROOT, 'bin', 'recall.js'));
  let par = lib.checkCodexParity(built);
  if (par.problems.length === 0) pass(`паритет после init: ${par.skills} скиллов, ${par.agents} агентов`);
  else fail(`паритет после init: ${par.problems.join('; ')}`);
  const coreSkills = fs.readdirSync(skillsDir).filter(d => fs.existsSync(path.join(skillsDir, d, 'SKILL.md')));
  const mirrored = coreSkills.filter(d => fs.existsSync(path.join(built, '.agents', 'skills', d, 'SKILL.md')));
  if (mirrored.length === coreSkills.length) pass(`все ${coreSkills.length} скиллов ядра есть в .agents/skills`);
  else fail(`в .agents/skills ${mirrored.length} из ${coreSkills.length} скиллов ядра`);
  // правка CLAUDE.md -> AGENTS.md устарел -> sync чинит
  fs.appendFileSync(path.join(built, 'CLAUDE.md'), '\n- новое правило домена\n');
  fs.mkdirSync(path.join(built, '.claude', 'skills', 'dom-x'), { recursive: true });
  fs.writeFileSync(path.join(built, '.claude', 'skills', 'dom-x', 'SKILL.md'), '---\nname: dom-x\ndescription: доменный скилл\n---\nтекст\n');
  fs.mkdirSync(path.join(built, '.claude', 'skills', '_tmpl'), { recursive: true });
  fs.writeFileSync(path.join(built, '.claude', 'skills', '_tmpl', 'SKILL.md'), '---\nname: _tmpl\ndescription: служебный шаблон\n---\nтекст\n');
  par = lib.checkCodexParity(built);
  if (par.problems.some(p => /AGENTS\.md устарел/.test(p)) && par.problems.some(p => /dom-x/.test(p))) pass('doctor ловит устаревший AGENTS.md и новый скилл без копии');
  else fail(`doctor не поймал рассинхрон: ${par.problems.join('; ')}`);
  execFileSync('node', [installed, 'sync'], { cwd: built, encoding: 'utf8', stdio: 'pipe' });
  par = lib.checkCodexParity(built);
  if (par.problems.length === 0) pass('sync восстанавливает паритет');
  else fail(`после sync: ${par.problems.join('; ')}`);
  if (!fs.existsSync(path.join(built, '.agents', 'skills', '_tmpl'))) pass('sync не зеркалит служебные скиллы _* в .agents/skills');
  else fail('sync скопировал служебный скилл _tmpl в .agents/skills');
  const agentsMd = fs.readFileSync(path.join(built, 'AGENTS.md'), 'utf8');
  if (agentsMd.includes('новое правило домена') && agentsMd.includes('доменно-независимые инструкции')) pass('AGENTS.md = CLAUDE.md + CLAUDE.core.md');
  else fail('AGENTS.md не содержит обе части');
  const toml = fs.readFileSync(path.join(built, '.codex', 'agents', 'work_reviewer.toml'), 'utf8');
  if (/^name = "work_reviewer"$/m.test(toml) && /^description = "/m.test(toml) && /^developer_instructions = '''/m.test(toml)) pass('work_reviewer.toml: name, description, developer_instructions');
  else fail('work_reviewer.toml без обязательных полей Codex');
  const reflectYaml = path.join(built, '.agents', 'skills', 'reflect', 'agents', 'openai.yaml');
  if (fs.existsSync(reflectYaml) && /allow_implicit_invocation: false/.test(fs.readFileSync(reflectYaml, 'utf8'))) pass('disable-model-invocation -> agents/openai.yaml');
  else fail('нет agents/openai.yaml для скилла с disable-model-invocation');
  const before = fs.readFileSync(path.join(built, 'CLAUDE.md'), 'utf8');
  execFileSync('node', [path.join(ROOT, 'bin', 'recall.js'), 'update', '--dir', built], { encoding: 'utf8', stdio: 'pipe' });
  if (fs.readFileSync(path.join(built, 'CLAUDE.md'), 'utf8') === before) pass('update не трогает CLAUDE.md');
  else fail('update изменил CLAUDE.md');
  if (fs.existsSync(path.join(built, '.agents', 'skills', 'dom-x', 'SKILL.md'))) pass('update зеркалит доменные скиллы');
  else fail('update потерял доменный скилл в .agents/skills');
} catch (e) {
  fail(`init smoke-тест упал: ${e.message}`);
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

// ── 9. Нейтральность ядра к агенту ────────────────────────
head('9. Ядро для двух агентов');
const CLAUDE_ONLY = /AskUserQuestion|Agent tool|subagent_type|основной Claude|Что делает Claude|ответа Claude|mcp__/;
let onlyClaude = 0;
for (const f of walk(path.join(ROOT, 'core', 'skills'), '.md').concat(walk(path.join(ROOT, 'core', 'agents'), '.md'))) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((l, i) => {
    // строка, где названы оба агента или дан запасной путь, - нейтральна
    if (CLAUDE_ONLY.test(l) && !/Codex|Иначе|иначе/.test(l)) { fail(`${rel(f)}:${i + 1}: инструмент только Claude Code без пути для Codex`); onlyClaude++; }
  });
}
if (onlyClaude === 0) pass('инструменты Claude Code упомянуты только вместе с путём для Codex');
const coreMd = fs.readFileSync(path.join(ROOT, 'core', 'CLAUDE.core.md'), 'utf8');
if (/## Claude Code и Codex/.test(coreMd) && /\.agents\/skills/.test(coreMd)) pass('CLAUDE.core.md: раздел «Claude Code и Codex»');
else fail('CLAUDE.core.md: нет раздела «Claude Code и Codex»');

// ── 10. Проверки контента ─────────────────────────────────
head('10. Проверки контента (doctor)');
{
  const lib = require(path.join(ROOT, 'bin', 'recall.js'));
  const fx = fs.mkdtempSync(path.join(require('os').tmpdir(), 'recall-content-'));
  const w = (p, v) => { fs.mkdirSync(path.dirname(path.join(fx, p)), { recursive: true }); fs.writeFileSync(path.join(fx, p), JSON.stringify(v)); };
  const graph = { version: 1, sections: [{ id: 'db', title: 'БД', order: 1 }],
    nodes: [{ id: 'db.a', title: 'A', section: 'db', turn: 1, summary: 's' }, { id: 'db.b', title: 'B', section: 'db', turn: 2, summary: 's' }],
    edges: [{ from: 'db.a', to: 'db.b', type: 'requires' }] };
  try {
    w('learning/graph.json', graph);
    w('learning/cards/fund-db.json', [
      { id: 'c1', node: 'db.a', type: 'qa', front: 'q', back: 'a' },
      { id: 'c2', node: 'db.b', type: 'choice', front: 'q', choices: ['x', 'y'], answer: 1 },
      { id: 'c3', node: 'db.a', type: 'cloze', front: 'лаг {{c1::реплики}}', back: '' }]);
    w('trainers/fund-x.json', { id: 'fund-x', type: 'schema', title: 'X', nodes: ['db.a'], brief: 'b',
      palette: ['client', 'service', 'cache'], rules: [{ id: 'r1', kind: 'requires_component', params: { type: 'cache' }, message: 'm' }, { id: 'r2', kind: 'latency', max_ms: 200, path: 'read', from_turn: 2, message: 'p99' }],
      reference: { nodes: [{ id: 'n1', type: 'client' }, { id: 'n2', type: 'service' }], edges: [{ from: 'n1', to: 'n2', protocol: 'http' }] } });
    w('trainers/fund-y.json', { id: 'fund-y', type: 'estimate', title: 'Y', nodes: ['db.b'], questions: [{ ask: 'rps', answer: 100, tolerance: 0.5 }] });
    w('learning/interview-bank.json', [{ id: 'q1', question: 'Что такое индекс?', node: 'db.a', level: 'middle', tracks: ['go'] }]);
    let r = lib.checkContent(fx);
    if (r.errors.length === 0 && r.stats.cards === 3 && r.stats.trainers === 2) pass('валидный контент проходит');
    else fail(`валидный контент: ${r.errors.join('; ')}`);
    // ломаем
    graph.edges.push({ from: 'db.b', to: 'db.a', type: 'requires' }, { from: 'db.a', to: 'db.z', type: 'related' });
    graph.nodes.push({ id: 'db.c', title: 'C', section: 'nope', turn: 5 });
    w('learning/graph.json', graph);
    w('learning/cards/fund-bad.json', [{ id: 'c1', node: 'db.q', type: 'choice', front: 'q', choices: ['x'], answer: 3 }]);
    w('trainers/fund-lat.json', { id: 'fund-lat', type: 'schema', title: 'L', nodes: ['db.a'], brief: 'b', palette: ['client'],
      rules: [{ id: 'l1', kind: 'latency', max_ms: -1, path: 'up', from_turn: 7, message: 'm' }], reference: { nodes: [], edges: [] } });
    w('trainers/fund-z.json', { id: 'fund-z', type: 'scenario', title: 'Z', nodes: ['db.a'], steps: [{ situation: 's', options: [{ text: 'a' }, { text: 'b' }] }] });
    r = lib.checkContent(fx);
    const expectErr = [/цикл по requires/, /узла db\.z нет/, /секции nope нет/, /turn должен быть/, /c1: id повторяется/, /узла db\.q нет/, /нет верного варианта/, /choice без choices/, /l1: max_ms/, /l1: path/, /l1: from_turn/];
    for (const re of expectErr) {
      if (r.errors.some(e => re.test(e))) pass(`ловит: ${re.source.replace(/\\/g, '')}`);
      else fail(`не ловит ${re}: ${r.errors.join('; ')}`);
    }
  } finally { fs.rmSync(fx, { recursive: true, force: true }); }
}

// ── 11. Веб-приложение: npm test и тексты ────────────────
head('11. Веб-приложение core/app');
{
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const t = (pkg.scripts && pkg.scripts.test) || '';
  if (/scripts\/validate\.js/.test(t) && /node --test\b/.test(t) && /core\/app\/test\/\*\.test\.js/.test(t)) pass('npm test: validate.js и node --test core/app/test/*.test.js');
  else fail(`npm test не запускает оба набора: ${t}`);
  const dashed = walk(path.join(ROOT, 'core', 'app')).filter(f => !f.includes(`${path.sep}vendor${path.sep}`) && /\.(js|mjs|json|css|html|md)$/.test(f))
    .filter(f => /[\u2014\u2013]/.test(fs.readFileSync(f, 'utf8')));
  if (dashed.length === 0) pass('core/app: без длинных тире (только -)');
  else fail(`длинные тире в core/app: ${dashed.map(rel).join(', ')}`);
}

// ── Итог ──────────────────────────────────────────────────
head(`Итог: ${checks} проверок, ${errors} ошибок`);
if (errors > 0) { console.log(`${C.red}ВАЛИДАЦИЯ НЕ ПРОЙДЕНА${C.reset}`); process.exit(1); }
console.log(`${C.green}ВСЁ ЧИСТО${C.reset}`);
