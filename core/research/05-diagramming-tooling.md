# Research #3: Инструментарий для схем (диаграммы в System Design)

> Назначение: как scale-school рисует архитектурные схемы. Диаграмма в SD — рабочий инструмент,
> не украшение (R2: «диаграмма — инструмент ведения разговора», whiteboarding — обучаемый навык).

## Решение: связка Mermaid (исходник) + Excalidraw (рендер/whiteboard)

### Почему так
- **Mermaid** — диаграмма ТЕКСТОМ: версионируется в git, диффается, ученик пишет схему как код.
  Ложится на главный сигнал оценки SD — **think-aloud** (текст заставляет вербализовать структуру).
  Стандарт для «схема в доке/коде».
- **Excalidraw** — движок рендера + whiteboard. Hand-drawn стиль = имитация реального интервью.
  В России Excalidraw и draw.io — самые ходовые для SD-собесов; Excalidraw особенно из-за whiteboard-стиля.

### Что используют в России для SD-схем (для справки)
Excalidraw, draw.io — основные. Miro/FigJam — командно. Mermaid — «схема в коде». Российских AI-интегрированных нет смысла брать.

## Статус инструмента в среде (проверено 2026-06-14)

**Excalidraw MCP подключён глобально** (`~/.claude.json`):
```json
"excalidraw": {
  "type": "stdio",
  "command": "node",
  "args": ["D:/SA/_tools/mcp_excalidraw/dist/index.js"],
  "env": { "EXPRESS_SERVER_URL": "http://127.0.0.1:3055", "ENABLE_CANVAS_SYNC": "true" }
}
```

**Доступные инструменты MCP:**
- `create_from_mermaid` — mermaid-текст → Excalidraw элементы на canvas (★ главный)
- `batch_create_elements` — точная сборка (rectangle/ellipse/diamond/arrow/text, arrows bind по id)
- `get_canvas_screenshot` — скриншот canvas как картинка (★ для разбора/проверки)
- `export_to_image` / `export_scene` / `export_to_excalidraw_url` — экспорт PNG/JSON/URL
- `update_element`, `align_elements`, `distribute_elements`, `group_elements`, `set_viewport`, `snapshot_scene` и др.

**ВАЖНЫЙ НЮАНС (учесть в setup среды):**
MCP stdio-часть работает, НО нужен отдельный **Express-сервер на порту 3055** (canvas-фронтенд,
путь `D:/SA/_tools/mcp_excalidraw/`). Сейчас НЕ запущен → `create_from_mermaid` падает с
`ECONNREFUSED 127.0.0.1:3055`.

→ Аналог `playwright install` в qa-automator. В scale-school `docs/setup.md` должен включать:
запуск canvas-сервера Excalidraw перед использованием диаграмм. Нужно найти команду старта
сервера (вероятно `npm start` / `node` в `D:/SA/_tools/mcp_excalidraw/` или docker).

## Как встроить в scale-school

1. **Скилл `diagramming`** — как рисовать архитектуру: уровни абстракции (C4: контекст→контейнеры→
   компоненты), нотация компонентов (LB, кеш, очередь, БД), читаемость, что показывать/скрывать.
2. **Reference-диаграммы** — Claude генерирует программно для каждой типовой задачи
   (URL shortener, news feed, chat...) через `create_from_mermaid` → экспорт PNG в `diagrams/`.
3. **В практике задач** — ученик описывает архитектуру (mermaid/словами) → Claude рендерит в
   Excalidraw → разбор по trade-off. Whiteboard как на интервью.
4. **Fallback без сервера** — если canvas-сервер не поднят, работаем с mermaid-текстом в .md
   (всё равно версионируется и читается); Excalidraw — когда нужен визуал/whiteboard-режим.

## TODO при построении
- [ ] Найти команду запуска Excalidraw canvas-сервера (порт 3055), добавить в docs/setup.md
- [ ] Скилл diagramming с C4-моделью и нотацией
- [ ] Папка diagrams/ для reference-архитектур (PNG + mermaid-исходники)
- [ ] Проверить пайплайн mermaid→excalidraw→screenshot после старта сервера
