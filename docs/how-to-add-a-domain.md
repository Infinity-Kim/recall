# Как добавить новую область (домен)

Пошагово: от пустой папки до работающей обучалки по твоей теме.

## 0. Что ты получишь
Обучалка = ядро `recall` (как учить) + твой домен (чему учить). Ядро уже есть. Твоя задача — наполнить домен.

## 1. Создай каркас
```bash
node bin/recall.js init my-course --domain "Название области" --lang русский
cd my-course
```
Появится структура: ядро в `.claude/skills/` + `recall-core/`, состояние в `progress/`, плейсхолдеры домена (`CLAUDE.md`, `learning/curriculum.json`, `challenges/`). Для Codex - `AGENTS.md`, `.agents/skills/`, `.codex/agents/`. CLI - в `recall-core/bin/recall.js`.

## 2. Собери research по области
```bash
node bin/recall.js research --domain "Название области"
```
Это создаст `domain-research/RESEARCH-BRIEF.md`. Открой обучалку в Claude Code или Codex и попроси:
> «Запусти deep research по брифу domain-research/RESEARCH-BRIEF.md»

Агент соберёт: канон тем, уровни сложности, типовые задачи, компетенции области, педагогическую специфику. Результат - в `domain-research/`.

## 3. Определи компетенции области
Из research выпиши 8-12 **наблюдаемых** компетенций (что отличает новичка от мастера, видно по рассуждению/работе). Впиши их ключами в:
- `progress/competencies.json` — `{"competency_key": {"p_known": 0.2, "observations": 0}}`
- `progress/scaffolding_level.json` — `{"competency_key": 2}`

Это включает движок диагностики (`diagnostics`) — он будет скрыто отслеживать пробелы и подкидывать микроуроки.

## 4. Построй curriculum
Замени `learning/curriculum.json` витками спирали из research. Принципы:
- Discovery первым (3 сессии: зачем+wow → как устроено → разбор примера).
- Interleaving (чередуй темы, не группируй).
- Worked example первым для новой темы (Sweller).
- Задачи-challenges между витками.

## 5. Напиши контентные скиллы области
Скопируй `templates/` шаблон скилла (или `.claude/skills/_domain-skill-EXAMPLE/`). Для каждой крупной темы — скилл с богатыми триггерами. Контентный скилл несёт **знание** области; педагогику (как подать) берёт ядро.

Рекомендации (из шаблона): аналогии, worked example первым, термины с переводом, таблицы сравнения, «типичные ошибки» + «вопрос для проверки» в конце.

## 6. Заполни доменную часть CLAUDE.md
В `CLAUDE.md` (в маркерах `<!-- DOMAIN -->`):
- Есть ли «единственно верный ответ» или область про trade-offs? (режим feedback)
- Список контентных скиллов с триггерами.
- Титулы уровней геймификации.
- Wow-эффект для Discovery.

## 7. Наполни банк задач
`challenges/README.md` — таблица задач от простых к сложным, с привязкой к компетенциям.

## 8. Собери копии для Codex, проверь и запусти
```bash
node recall-core/bin/recall.js sync     # AGENTS.md, .agents/skills, .codex/agents
node recall-core/bin/recall.js doctor
```
Зелёный - открой папку в Claude Code (`/onboarding`) или Codex (`$onboarding`). Веб - `node recall-core/bin/recall.js serve`.

`doctor` проверяет и контент, если он есть: `learning/graph.json` и `graph.parts/`, `learning/cards/`, `learning/interview-bank.json`, `trainers/`. Ловит: нет обязательных полей, ссылку на несуществующий узел графа, ребро на несуществующий узел, цикл по `requires`, повтор id, тип компонента или протокола вне каталога, тренажёр без верного ответа.

## Что НЕ нужно трогать
Ядро (`.claude/skills/` педагогические, `recall-core/`, `progress-schema`) не редактируй вручную: оно обновляется через `recall update`, и правки затрутся. Копии для Codex (`AGENTS.md`, `.agents/skills/`, `.codex/agents/`) тоже не правь - их пересобирает `sync`. Доменное (контентные скиллы, curriculum, research, доменная часть CLAUDE.md) - твоё, обновление его не трогает.

## Адаптация под разные области
- **Область с trade-offs** (проектирование, стратегия) → feedback в режиме «какой выбор и почему», think-aloud, worked examples, диаграммы.
- **Область фактов** (язык, термины, факты) → упор на spaced-review (SM-2), drill, quiz. diagramming можно не использовать.
- **Область навыка** (письмо, код, расчёты) → scaffolding с генерацией, practice с разбором.

Ядро поддерживает все три — настройка идёт через curriculum, компетенции и доменную часть CLAUDE.md.
