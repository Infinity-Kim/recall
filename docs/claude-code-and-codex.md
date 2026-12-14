# Claude Code и Codex

Обучалка recall работает в обоих агентах с одной педагогикой и одним состоянием. Источник правды - файлы Claude Code, копии для Codex собирает `node recall-core/bin/recall.js sync`. `init` и `update` вызывают `sync` сами.

## Что во что превращается

| Claude Code | Codex | Как собирается |
|---|---|---|
| `CLAUDE.md` + `recall-core/CLAUDE.core.md` | `AGENTS.md` | склейка: шапка про Codex, CLAUDE.md, CLAUDE.core.md. Строки-импорты `@путь` вклеиваются текстом |
| `.claude/skills/<имя>/` | `.agents/skills/<имя>/` | копия всей папки, ядро и домен. Лишние скиллы в копии удаляются |
| `disable-model-invocation: true` в SKILL.md | `agents/openai.yaml`, `policy.allow_implicit_invocation: false` | дописывается в копию |
| `.claude/agents/<имя>.md` | `.codex/agents/<имя_>.toml` | `name` (дефис заменён на `_`), `description`, тело агента идёт в `developer_instructions` |

`CLAUDE.md` и `.claude/` sync не трогает. Правки в `AGENTS.md`, `.agents/skills` и сгенерированных `.toml` затрутся на следующем sync.

## Как Codex это читает

- **AGENTS.md** - Codex склеивает `AGENTS.md` от корня репозитория до текущей папки, предел 32 KiB (`project_doc_max_bytes`). Читает 1 раз при запуске: после sync перезапусти Codex. [Документация](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
- **Скиллы** - `.agents/skills` в каждой папке от текущей до корня репозитория. Frontmatter: `name` и `description`. Вызов `$имя` или `/skills`. С CLI 0.176 модель видит в стартовом списке только имена, поэтому имя скилла должно называть задачу. [Документация](https://learn.chatgpt.com/docs/build-skills)
- **Сабагенты** - TOML в `.codex/agents/`, поля `name`, `description`, `developer_instructions`. Codex запускает их по явной просьбе или по инструкции скилла. Проектный `.codex/` грузится только в доверенном проекте. [Документация](https://learn.chatgpt.com/docs/agent-configuration/subagents.md)

## Правила ядра для двух агентов

- **Вопрос с вариантами:** есть инструмент вопросов с вариантами (в Claude Code - AskUserQuestion) - используй, иначе пронумерованный список в тексте.
- **Субагент недоступен:** основной агент делает его работу сам по `.claude/agents/<имя>.md`.
- **MCP не подключён** (например, Excalidraw): скилл переходит на текстовый fallback, обучение не блокируется.
- **Команды:** в тексте скиллов они записаны как `/learn`, в Codex это `$learn`.

`scripts/validate.js` падает, если в `core/skills` или `core/agents` появился инструмент только Claude Code без пути для Codex.

## Что проверяет doctor

- копия `.agents/skills` совпадает с `.claude/skills` побайтно;
- у каждого `.claude/agents/*.md` есть актуальный `.toml`;
- `AGENTS.md` равен свежей склейке и не больше 32 KiB;
- `name` скилла совпадает с папкой, `description` не длиннее 1 024 символов;
- Node 22.5 или новее и `node:sqlite` грузится;
- граф, карточки, вопросы собеса и тренажёры: обязательные поля, ссылки на узлы графа, циклы по `requires`, каталог компонентов и протоколов.

## Веб и терминал

```bash
node recall-core/bin/recall.js serve [--port 4317]   # веб
node recall-core/bin/recall.js train                 # тренажёр в терминале
node recall-core/bin/recall.js state <команда>       # JSON для агентов
```

CLI сам ищет обучалку вверх от текущей папки по `.recall.json`, `--dir` задаёт её явно. Если `recall-core/app` ещё нет, команда пишет, какого файла не хватает, и предлагает `update`.
