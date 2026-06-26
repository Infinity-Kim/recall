#!/usr/bin/env node
/**
 * recall — CLI для создания AI-обучалок на базе переиспользуемого педагогического ядра.
 *
 * Команды:
 *   recall init <name> --domain "..." [--lang русский] [--research]
 *   recall update [--dir .] [--dry-run]
 *   recall research --domain "..." [--dir .]
 *   recall doctor [--dir .]
 *
 * Зависимостей нет — только встроенные модули Node (fs, path).
 * Принцип: ядро копируется (без симлинков, Windows-friendly). update уважает доменные файлы.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');           // корень репо recall
const MANIFEST = path.join(ROOT, 'core-files.json');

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

function readManifest() {
  if (!fs.existsSync(MANIFEST)) {
    err(`Не найден ${MANIFEST}. Запускай CLI из репо recall.`);
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { args[key] = next; i++; }
      else { args[key] = true; }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function copyRecursive(src, dst, { overwrite = true, transform = null } = {}) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dst, entry), { overwrite, transform });
    }
  } else {
    if (!overwrite && fs.existsSync(dst)) return;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (transform && /\.(md|json|txt)$/.test(src)) {
      let content = fs.readFileSync(src, 'utf8');
      content = transform(content);
      fs.writeFileSync(dst, content);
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

// ── команда: init ─────────────────────────────────────────
function cmdInit(args) {
  const name = args._[0];
  const domain = args.domain;
  const lang = args.lang || 'русский';

  if (!name || !domain) {
    err('Использование: recall init <name> --domain "Название области" [--lang русский] [--research]');
    process.exit(1);
  }

  const targetDir = path.resolve(process.cwd(), name);
  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
    err(`Папка ${targetDir} уже существует и не пуста. Выбери другое имя или очисти её.`);
    process.exit(1);
  }

  const placeholders = {
    DOMAIN_NAME: domain,
    DOMAIN_SLUG: slugify(domain),
    LANGUAGE: lang,
    LEVEL_1_TITLE: 'Новичок',
  };
  const transform = makeTransform(placeholders);
  const m = readManifest();

  head(`Создаю обучалку «${name}» по области «${domain}»`);

  // 1. Ядро (core) — копируется как есть
  for (const { from, to } of m.core.copy) {
    const src = path.join(ROOT, from);
    const dst = path.join(targetDir, to);
    if (fs.existsSync(src)) { copyRecursive(src, dst, { overwrite: true }); ok(`ядро: ${to}`); }
  }

  // 2. Шаблоны домена (template) — с подстановкой плейсхолдеров
  for (const { from, to } of (m.template.render || [])) {
    const src = path.join(ROOT, from);
    const dst = path.join(targetDir, to);
    if (fs.existsSync(src)) { copyRecursive(src, dst, { overwrite: true, transform }); ok(`шаблон: ${to}`); }
  }
  for (const dir of (m.template.mkdir || [])) {
    fs.mkdirSync(path.join(targetDir, dir), { recursive: true });
    fs.writeFileSync(path.join(targetDir, dir, '.gitkeep'), '');
  }

  // 3. Состояние ученика (generated) — пустое из схем
  for (const { from, to } of m.generated.copy) {
    const src = path.join(ROOT, from);
    const dst = path.join(targetDir, to);
    if (fs.existsSync(src)) { copyRecursive(src, dst, { overwrite: true, transform }); }
  }
  ok('состояние ученика (progress/)');

  // 4. Маркер версии ядра
  fs.writeFileSync(path.join(targetDir, '.recall.json'), JSON.stringify({
    core_version: m.version, domain, domain_slug: slugify(domain), lang, created: '(stamp on commit)'
  }, null, 2));

  head('Готово');
  log(`Обучалка создана: ${C.bold}${targetDir}${C.reset}`);
  log(`\nДальше:`);
  log(`  1. ${C.dim}cd ${name}${C.reset}`);
  if (args.research) {
    log(`  2. Research по домену запущу сейчас (флаг --research)...`);
    cmdResearch({ domain, dir: targetDir, _fromInit: true });
  } else {
    log(`  2. ${C.cyan}recall research --domain "${domain}"${C.reset} — собрать research-базу области (опц.)`);
  }
  log(`  3. Наполни контентные скиллы области в .claude/skills/ и learning/curriculum.json`);
  log(`  4. Открой папку в Claude Code → команда ${C.cyan}/onboarding${C.reset}`);
}

// ── команда: update ───────────────────────────────────────
function cmdUpdate(args) {
  const dir = path.resolve(process.cwd(), args.dir || '.');
  const marker = path.join(dir, '.recall.json');
  if (!fs.existsSync(marker)) {
    err(`${dir} не выглядит как recall-обучалка (нет .recall.json). Запускай из её папки или укажи --dir.`);
    process.exit(1);
  }
  const dryRun = !!args['dry-run'];
  const m = readManifest();

  head(`Обновляю ядро в ${dir}${dryRun ? ' (dry-run)' : ''}`);
  warn('Перезаписываются ТОЛЬКО core-файлы (ядро). Доменные файлы и progress/ не трогаются.');

  for (const { from, to } of m.core.copy) {
    const src = path.join(ROOT, from);
    const dst = path.join(dir, to);
    if (!fs.existsSync(src)) continue;
    if (dryRun) { log(`  ${C.dim}обновил бы:${C.reset} ${to}`); }
    else { copyRecursive(src, dst, { overwrite: true }); ok(`обновлено: ${to}`); }
  }

  // обновим версию в маркере
  if (!dryRun) {
    const meta = JSON.parse(fs.readFileSync(marker, 'utf8'));
    meta.core_version = m.version;
    fs.writeFileSync(marker, JSON.stringify(meta, null, 2));
  }
  head(dryRun ? 'Dry-run завершён (ничего не записано)' : 'Ядро обновлено');
  if (!dryRun) log(`Доменные скиллы, curriculum, research и прогресс ученика сохранены без изменений.`);
}

// ── команда: research ─────────────────────────────────────
function cmdResearch(args) {
  const domain = args.domain;
  const dir = path.resolve(process.cwd(), args.dir || '.');
  if (!domain) {
    err('Использование: recall research --domain "Название области"');
    process.exit(1);
  }
  head(`Research-задание по области «${domain}»`);
  warn('CLI не вызывает LLM напрямую. Он генерирует ЗАДАНИЕ для Claude Code, которое запускает deep research.');

  const briefPath = path.join(dir, 'domain-research', 'RESEARCH-BRIEF.md');
  fs.mkdirSync(path.dirname(briefPath), { recursive: true });
  const brief = researchBrief(domain);
  fs.writeFileSync(briefPath, brief);
  ok(`Создан бриф: ${path.relative(process.cwd(), briefPath)}`);
  log(`\nЧтобы запустить research:`);
  log(`  Открой обучалку в ${C.cyan}Claude Code${C.reset} и скажи:`);
  log(`  ${C.dim}«Запусти deep research по брифу domain-research/RESEARCH-BRIEF.md»${C.reset}`);
  log(`\nClaude разложит область на канон тем, уровни сложности, типовые задачи и компетенции —`);
  log(`результат ляжет в domain-research/ и станет основой curriculum.`);
}

function researchBrief(domain) {
  return `# Research-бриф: ${domain}

> Сгенерирован \`recall research\`. Это задание для deep research по области «${domain}»,
> чтобы собрать основу для обучалки (canon тем, уровни, задачи, компетенции).
> Запусти: открой обучалку в Claude Code и попроси выполнить этот бриф через deep research.

## Что нужно собрать

### 1. Канон знаний области
Ключевые книги/ресурсы/авторитеты по «${domain}» с реальными оглавлениями. Что считается must-know.

### 2. Темы по уровням сложности
Полный список тем от нуля к продвинутому, сгруппированный по уровням. Для каждой — 1-2 строки сути.
Это станет скелетом спирального curriculum (learning/curriculum.json).

### 3. Типовые задачи / упражнения
15-20 практических задач области от простых к сложным, с указанием какие концепции каждая тренирует.
Это банк challenges/.

### 4. Компетенции для BKT-трекинга
8-12 наблюдаемых компетенций области (что отличает новичка от мастера). Для каждой — сигналы
применения/непременения в работе ученика. Это competencies.json (движок diagnostics).
Учитывай: компетенция должна быть наблюдаема через рассуждение/артефакты ученика, а не через тест.

### 5. Педагогическая специфика области
- Есть ли «единственно верный ответ» или область про trade-offs? (влияет на feedback)
- Что тренируется drill'ом (факты для spaced repetition), что — разбором (worked examples)?
- Типичные ошибки новичков (для stealth-диагностики).
- Хороший wow-эффект для Discovery (что показать в первые минуты, до сложности).

## Формат результата
Markdown-файлы в \`domain-research/\`:
- \`canon.md\` — книги, темы по уровням
- \`challenges.md\` — банк задач
- \`competencies.md\` — компетенции + сигналы для BKT
- \`pedagogy.md\` — специфика обучения области

## После research
На основе \`domain-research/\` заполни:
- \`learning/curriculum.json\` (витки спирали)
- \`progress/competencies.json\` и \`scaffolding_level.json\` (ключи-компетенции)
- контентные скиллы области в \`.claude/skills/\`
- доменную часть \`CLAUDE.md\`
`;
}

// ── команда: doctor ───────────────────────────────────────
function cmdDoctor(args) {
  const dir = path.resolve(process.cwd(), args.dir || '.');
  head(`Проверка обучалки: ${dir}`);
  let problems = 0;

  const marker = path.join(dir, '.recall.json');
  if (fs.existsSync(marker)) ok('.recall.json найден');
  else { warn('.recall.json не найден — это не recall-обучалка или старая версия'); problems++; }

  // JSON-валидность состояния
  const progressDir = path.join(dir, 'progress');
  if (fs.existsSync(progressDir)) {
    for (const f of fs.readdirSync(progressDir).filter(x => x.endsWith('.json'))) {
      try { JSON.parse(fs.readFileSync(path.join(progressDir, f), 'utf8')); ok(`progress/${f} валиден`); }
      catch { err(`progress/${f} — битый JSON`); problems++; }
    }
  } else { warn('нет папки progress/'); problems++; }

  // скиллы
  const skillsDir = path.join(dir, '.claude', 'skills');
  if (fs.existsSync(skillsDir)) {
    const skills = fs.readdirSync(skillsDir).filter(s => fs.existsSync(path.join(skillsDir, s, 'SKILL.md')));
    ok(`${skills.length} скиллов с SKILL.md`);
    if (!skills.includes('onboarding')) { warn('нет скилла onboarding (ядро)'); problems++; }
    if (!skills.includes('feedback')) { warn('нет скилла feedback (ядро)'); problems++; }
  } else { err('нет .claude/skills/'); problems++; }

  // незаполненные плейсхолдеры
  const claudeMd = path.join(dir, 'CLAUDE.md');
  if (fs.existsSync(claudeMd)) {
    const c = fs.readFileSync(claudeMd, 'utf8');
    if (c.includes('{{') ) { warn('CLAUDE.md содержит незаполненные {{плейсхолдеры}}'); problems++; }
    else ok('CLAUDE.md без незаполненных плейсхолдеров');
  }

  head(problems === 0 ? 'Всё в порядке' : `Найдено замечаний: ${problems}`);
}

// ── роутер ────────────────────────────────────────────────
function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const args = parseArgs(argv.slice(1));

  switch (cmd) {
    case 'init': return cmdInit(args);
    case 'update': return cmdUpdate(args);
    case 'research': return cmdResearch(args);
    case 'doctor': return cmdDoctor(args);
    case 'version': case '--version': case '-v':
      return log(`recall ${readManifest().version}`);
    default:
      head('recall — фреймворк AI-обучалок');
      log(`
${C.bold}Команды:${C.reset}
  ${C.cyan}recall init <name> --domain "Область"${C.reset}   создать обучалку
       [--lang русский] [--research]
  ${C.cyan}recall update [--dir .] [--dry-run]${C.reset}      докатить обновлённое ядро
  ${C.cyan}recall research --domain "Область"${C.reset}       сгенерировать research-бриф области
  ${C.cyan}recall doctor [--dir .]${C.reset}                  проверить обучалку
  ${C.cyan}recall version${C.reset}

${C.dim}Принцип: ядро (психология обучения) + домен (контент+research) = обучалка.
Ученик объясняет → наставник дозадаёт вопросы, закрывая пробелы → результат повторяется.${C.reset}
`);
  }
}

main();
