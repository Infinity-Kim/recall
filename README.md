# recall

**Переиспользуемое педагогическое ядро для AI-обучалок. Работает в Claude Code и OpenAI Codex, плюс веб и терминал.**

[![validate](https://github.com/Infinity-Kim/recall/actions/workflows/validate.yml/badge.svg)](https://github.com/Infinity-Kim/recall/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white)](package.json)
![Skills](https://img.shields.io/badge/skills-19-blue)
![Zero deps](https://img.shields.io/badge/dependencies-0-success)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-d97757)](https://claude.com/claude-code)
[![Codex](https://img.shields.io/badge/OpenAI-Codex-412991)](https://developers.openai.com/codex)

> Ученик объясняет своё понимание → наставник дозадаёт вопросы, закрывая пробелы → результат сохраняется и повторяется по интервалам.

`recall` — это не курс. Это **движок обучения**: психология, обратная связь, интервальные повторения, диагностика пробелов, профили ученика. Он не знает, *чему* учит — ты докладываешь область (контент + research), и получаешь готовую адаптивную обучалку.

```
recall (ядро: как учить) + домен (контент + research: чему учить) = обучалка
```

## Зачем

Если ты строишь обучалку в Claude Code, 70% работы — это **педагогика**: как давать обратную связь, чтобы не сломать мотивацию; как дозировать помощь; как не дать забыть; как подстроиться под конкретного ученика. Эта часть одинакова для любой темы — от System Design до французского языка. `recall` выносит её в переиспользуемое ядро, обоснованное исследованиями.

## Что внутри ядра

| Блок | Содержание |
|---|---|
| **Педагогика** | feedback (процессная похвала, мудрая обратная связь), scaffolding (5 уровней, отступает), session-flow (пайплайн сессии), spaced-review (SM-2), discover, learn, practice, hint, explain, critique, review, reflect, quiz, status |
| **Профили** | onboarding (входной опрос) + 4 профиля ученика (психология по полу/возрасту/опыту, расширяемо) |
| **Коммуникация** | communication (тон, регистр, сленг ↔ литературное письмо, язык принадлежности) |
| **Диагностика** | diagnostics (Bayesian Knowledge Tracing для компетенций) |
| **Инструменты** | diagramming (Mermaid + Excalidraw), агенты work-reviewer / quiz-master |
| **Состояние** | схемы JSON прогресса ученика |
| **Research** | психология обучения — обоснование каждого решения ядра |

## Установка и использование

Зависимостей нет - нужен только Node 22.5 или новее (веб и state используют встроенный `node:sqlite`, без флага он есть с 22.13).

```bash
git clone <repo> recall
cd recall

# создать обучалку по своей области
node bin/recall.js init my-course --domain "Название области"

# (опц.) собрать research-базу области — генерит бриф для deep research в Claude Code
node bin/recall.js research --domain "Название области"

# докатить обновлённое ядро в существующую обучалку (не трогает твой контент)
node bin/recall.js update --dir path/to/course

# проверить обучалку: паритет Claude/Codex, AGENTS.md, Node, граф, карточки, тренажёры
node bin/recall.js doctor --dir path/to/course
```

`init` кладёт CLI в обучалку: `recall-core/bin/recall.js`. Дальше всё, кроме `init` и `update`, запускается из обучалки без репо recall рядом. `update` берёт ядро из репо: `node <recall>/bin/recall.js update --dir .` или `node recall-core/bin/recall.js update --from <recall>`.

После `init`:
1. (Опц.) запусти research по домену - агент разложит область на канон, уровни, задачи, компетенции.
2. Наполни контентные скиллы области в `.claude/skills/` и `learning/curriculum.json`, затем `node recall-core/bin/recall.js sync`.
3. Открой папку в **Claude Code** (`/onboarding`) или в **Codex** (`$onboarding`).

## Claude Code и Codex

Одна обучалка, одни инструкции, одно состояние. Источник правды - файлы Claude Code, копии для Codex собирает `recall sync` (его же вызывают `init` и `update`).

| Что | Claude Code | Codex |
|---|---|---|
| Инструкции | `CLAUDE.md` + `recall-core/CLAUDE.core.md` | `AGENTS.md` - склейка обоих |
| Скиллы | `.claude/skills/<имя>/`, вызов `/имя` | `.agents/skills/<имя>/`, вызов `$имя` |
| Субагенты | `.claude/agents/work-reviewer.md`, `quiz-master.md` | `.codex/agents/work_reviewer.toml`, `quiz_master.toml` |
| Скилл только по вызову | `disable-model-invocation: true` | `agents/openai.yaml`: `allow_implicit_invocation: false` |

- Правь только `CLAUDE.md` и `.claude/`. `AGENTS.md`, `.agents/skills` и `.codex/agents` пересобираются и правки в них затрутся.
- `doctor` сравнивает копии с источником и пишет, что разошлось.
- Codex читает AGENTS.md до 32 KiB (`project_doc_max_bytes`), `doctor` предупреждает о превышении.
- Агентов из `.codex/` Codex грузит только в доверенном проекте. Без них скиллы review и quiz делают ту же работу в основном агенте.
- Где нужен вопрос с вариантами, ядро пишет: есть такой инструмент у агента - используй, иначе пронумерованный список в тексте.

Подробности и ссылки на документацию Codex - [docs/claude-code-and-codex.md](docs/claude-code-and-codex.md).

## Веб и терминал

Из папки обучалки:

```bash
node recall-core/bin/recall.js serve            # веб на http://localhost:4317, порт: --port
node recall-core/bin/recall.js train            # тренажёр в терминале
node recall-core/bin/recall.js state <команда>  # состояние для агентов, печатает JSON
```

Веб, терминал и оба агента пишут в одно состояние: `progress/*.json` и `progress/recall.db` (SQLite). Агент читает и пишет базу через `state`, а не напрямую. Код приложения лежит в `core/app/` и раскладывается в `recall-core/app/`.

## Как это работает

1. **Входной опрос** (`onboarding`) определяет профиль ученика — от него зависят тон, темп, подача.
2. **Сессия** идёт по пайплайну: разогрев → повторения → основная работа → рефлексия.
3. **Обратная связь** — процессная, не «молодец»; ошибки как норма; для областей с trade-offs — «какой выбор и почему», не «правильно/неправильно».
4. **Диагностика** (BKT) скрыто отслеживает пробелы по рассуждению ученика → микроуроки.
5. **Повторения** (SM-2) не дают забыть факты.
6. **Scaffolding** отступает по мере роста — ученик делает всё больше сам.

## Научная база

Каждое решение привязано к исследованию: Выготский (ZPD), Bjork (Generation > Reading, spacing), Sweller (worked examples), Dweck & Mueller (процессная похвала), Cohen et al. (мудрая обратная связь), Keith & Frese (климат ошибок), Corbett & Anderson (BKT), Ericsson (deliberate practice), Deci & Ryan (SDT). Подробности — в `core/research/`.

## Структура репозитория

```
recall/
├── core/                 # ЯДРО (доменно-независимое)
│   ├── skills/           # педагогические скиллы + onboarding + communication + diagramming
│   ├── agents/           # work-reviewer, quiz-master
│   ├── progress-schema/  # шаблоны состояния ученика
│   ├── research/         # психология обучения (обоснование)
│   ├── CLAUDE.core.md    # доменно-независимые инструкции
│   └── MANIFEST.md       # что ядро, что домен
├── templates/            # плейсхолдеры домена (CLAUDE.md, curriculum, скилл-шаблон)
├── core/app/             # веб, state и терминальный тренажёр, в обучалке - recall-core/app/
├── bin/recall.js         # CLI: init, update, sync, doctor, serve, state, train, research
├── examples/             # примеры обучалок поверх ядра
├── docs/                 # как добавить домен, Claude Code и Codex
└── core-files.json       # манифест файлов для CLI
```

## Лицензия

MIT.

---

*Имя `recall` — от retrieval practice, научного ядра движка: вспоминание укрепляет память сильнее перечитывания.*
