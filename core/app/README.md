# core/app - веб-приложение и слой состояния обучалки

Без npm-зависимостей: Node >= 22.5 (`node:sqlite`; на 22.5-22.12 - флаг `--experimental-sqlite`), фронт - ванильный JS без сборки.

## Запуск
- Веб: `require('./server').start({dir, port: 4317})` или `node core/app/server.js --dir <обучалка>`.
- CLI для агентов: `require('./lib/state').cli(argv, {dir})` или `node core/app/lib/state.js <команда> --dir <обучалка>`. Список команд: `state help`.
- Терминальный тренажёр: `require('./term').run({dir})` или `node core/app/term.js --dir <обучалка>`.

## Файлы
| Файл | Что делает |
|---|---|
| `server.js` | статика `public/`, REST `/api/*`, SSE `/api/stream` (event `change`, `{sources:["files"|"db"], origin}`) |
| `lib/db.js` | `progress/recall.db`, миграции по `PRAGMA user_version` |
| `lib/fsrs.js` | FSRS-5: `review(card, rating, now)`, `retrievability`, `preview` |
| `lib/mastery.js` | освоение узла и статусы locked/available/learning/mastered |
| `lib/content.js` | чтение `learning/*`, `trainers/*`, `progress/*.json` с кэшем по mtime |
| `lib/state.js` | класс `Recall` (общий для CLI и API) и `cli()`: возвращает JSON, печатает `bin/recall.js` |
| `term.js` | терминальный тренажёр на readline |
| `public/app.js` | оболочка UI, реестр модулей `window.RecallApp`, вкладки Сегодня, Карточки, Собес, Оффер, Прогресс |

## Модули UI
Модуль - `public/modules/<id>/index.js` (ES-модуль). Оболочка грузит все модули из `GET /api/meta` -> `modules`.

```js
window.RecallApp.register({
  id: 'graph', title: 'Граф', order: 20,
  mount(el, api) {            // el - контейнер вкладки
    // api.get(path), api.post(path, body), api.patch, api.del
    // api.on('change', fn) - обновления с диска и из БД; вернёт функцию отписки
    // api.go(tabId, params) - перейти на вкладку; api.toast(text)
    // api.copy(text) - в буфер; api.h(tag, attrs, ...children) - создание DOM
    return { update(detail) {}, unmount() {} }; // необязательно
  },
});
```

## Маршруты плагинов
`lib/schema-*.js` может экспортировать `routes = {'POST /api/schema/check': (ctx) => result}`; `ctx = {params, query, body, recall, dir}`. Сервер подключит их при старте.

## Команды state (JSON)
`today`, `due`, `review <id> <1-4>`, `cards [add]`, `graph`, `node <id>`, `trainers`, `trainer <id>`, `attempts`, `attempt add <trainer_id> <json>`, `tracker list|add|move|update|remove`, `interview next|list|show|grade`, `event`, `events`, `livecoding [id]`, `growth`, `seed-mistakes <json>`, `reflect <json>`, `progress`, `health`, `readiness`, `plan get|set|reset <n>`. Полный список - `state help`.

## Готовность и перестройка плана
- `state readiness` и `GET /api/readiness`: readiness = sum(w*mastery)/sum(w), шанс оффера - Монте-Карло (детерминированный seed), разбивка по секциям, топ-10 тем по недобору w*(1-mastery). Веса и параметры собеса - `learning/readiness.json`, без файла - `interview_freq` узлов графа.
- `progress/plan_overrides.json`: `{"version":1,"days":{"<n>":{день как в curriculum}},"log":[{ts,day,action,reason}]}`. День из overrides полностью заменяет день curriculum в `today`. Пишет только `state plan set <n> '<json>' --reason "..."` и `state plan reset <n>` (атомарно, битый файл - ошибка без перезаписи).
- Правило схемы `{"kind":"latency","max_ms":200,"path":"read","from_turn":2}`: нарушение, если p99 при x1 выше max_ms. Пока виток тренажёра меньше from_turn, правило не в счёте и показывается подсказкой (`deferred` в ответе validate).

- `seed-mistakes` - ошибки ученика в карточки FSRS: `[{"mistake":"...","fix":"...","node":"net.http","priority":"high|medium|periodic","topic":"..."}]` -> `learning/cards/mistakes.json` (теги `mistake`, приоритет) и `progress/mistakes_log.json`. Повторный засев обновляет, а не дублирует. Карточки `high` идут первыми среди новых.
- `growth` - доказательства роста: тренажёры и задачи, решённые самим (первая попытка -> лучшая), рост p_known компетенций от первого дневного снимка (`competency_history`), рост оценки на вопросах собеса, старые ошибки, которые теперь вспоминаются.
- Лайвкодинг: `livecoding/<id>/README.md` (+ `meta.json` с `nodes`, `day`), попытка - `attempt add livecoding:<id> {"score":1}`.

## Освоение узла
`mastery = 0.4 * карточки + 0.3 * компетенции + 0.3 * тренажёры` по доступным сигналам. Карточка = `R * min(1, S / 10 дней)`: один удачный повтор сегодня ещё не делает узел освоенным. `mastered >= 0.8`, пререквизит открывает узел с `0.6`.

## Тесты
`node --test "core/app/test/**/*.test.js"` - fsrs, mastery, state, API (с SSE), терминал.
