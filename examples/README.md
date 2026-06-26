# Примеры обучалок на ядре recall

Реальные обучалки, построенные поверх `recall`, — как образец того, что докладывается в доменный слой.

## system-design (scale-school)

Обучалка по System Design — первый домен, на котором обкатано ядро.

**Что добавил домен поверх ядра:**
- **Контентные скиллы** (12): estimation, networking-infra, databases, caching, queues-streaming, consistency-cap, scaling, reliability, observability, architecture-styles + доменные диагностика/теория.
- **Компетенции** (9): requirements_clarification, estimation_skill, knowledge_of_components, tradeoff_reasoning, scalability_thinking, failure_thinking, data_modeling, communication_thinkaloud, proactiveness_driving.
- **Curriculum**: 9 витков спирали (основы → расчёты → сети → БД/кеш → очереди/масштаб → CAP → надёжность → архитектура → интервью).
- **Research**: канон (DDIA/Кабанчик, Alex Xu, SRE, Newman), latency numbers, 20 типовых задач.
- **Доменная специфика**: область trade-offs (нет «правильно/неправильно»), think-aloud как сигнал, диаграммы (Mermaid+Excalidraw), wow-эффект Discovery = прикинуть нагрузку реального сервиса за 2 минуты.

**Что взял из ядра без изменений:**
Всю педагогику (feedback, scaffolding, session-flow, spaced-review, diagnostics, attention-monitor), профили + onboarding, communication, движки BKT/SM-2, схемы состояния.

Это показывает соотношение: ~70% (ядро) переиспользуется, ~30% (домен) пишется заново.

## qa-automator

Обучалка по автоматизации тестирования (Python + Playwright). Исторически первая — из неё и scale-school выделено ядро recall.

---

> Чтобы построить свою: см. [docs/how-to-add-a-domain.md](../docs/how-to-add-a-domain.md).
