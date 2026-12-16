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
| `lib/state.js` | класс `Recall` (общий для CLI и API) и `cli()` |
| `term.js` | терминальный тренажёр на readline |
| `public/app.js` | оболочка UI, реестр модулей `window.RecallApp` |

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
