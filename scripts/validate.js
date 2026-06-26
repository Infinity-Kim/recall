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
  for (const { from } of all) {
    if (fs.existsSync(path.join(ROOT, from))) pass(`источник существует: ${from}`);
    else fail(`источник не найден: ${from}`);
  }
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
    'progress/profile.json', 'CLAUDE.md', 'learning/curriculum.json', '.recall.json'];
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
  if (okBuild) pass('init: все ключевые артефакты на месте');
} catch (e) {
  fail(`init smoke-тест упал: ${e.message}`);
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

// ── Итог ──────────────────────────────────────────────────
head(`Итог: ${checks} проверок, ${errors} ошибок`);
if (errors > 0) { console.log(`${C.red}ВАЛИДАЦИЯ НЕ ПРОЙДЕНА${C.reset}`); process.exit(1); }
console.log(`${C.green}ВСЁ ЧИСТО${C.reset}`);
