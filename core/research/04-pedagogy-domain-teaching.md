# Research #2 — Часть 3: Педагогика обучения System Design

> Источник: онлайн-исследование (14 веб-поисков + first-источники Hello Interview, system-design-primer, Sweller).
> Назначение: как давать фидбек по дизайну, как трекать компетенции, как строить практику.

---

## 1. КАК ЛЮДИ УЧАТСЯ ПРОЕКТИРОВАТЬ СИСТЕМЫ

### 1.1. Принципиальное отличие от обучения программированию (ВАЖНЕЙШЕЕ)

| Программирование | System Design |
|---|---|
| Есть «правильный» ответ, проходит тест | **Нет единственно верного ответа**, пространство решений |
| Обратная связь автоматическая (pytest) | Машина не оценивает — оценивает только рассуждение |
| Оценивается артефакт (код работает) | Оценивается **процесс рассуждения** (requirements → дизайн) |
| Convergent | Divergent → convergent (расширить, потом обосновать) |

Цитата: *«System design is all about trade-offs. There's rarely a single best option.»* → **Скилл фидбека не может работать в парадигме «правильно/неправильно»**, только «какой trade-off выбрал и обосновал ли».

Нюанс: код — фундамент дизайна, не противоположность. *«You can't model latency impact without understanding how network calls work.»*

### 1.2. Ментальные модели и аналогии
Эксперты оперируют внутренними динамическими моделями, думают на уровне абстракций (zoom-in только в важное). Аналогии — носитель интуиции (Hydra/anti-fragile для failure, «blast radius» для отказов). Параллельно — **first-principles thinking** (вывести из основ, не копировать). Зрелый дизайнер переключается между «есть паттерн» и «выведем с нуля».

### 1.3. Архитектурная интуиция (копирование → синтез)
1. **Паттерны как chunking** — новичок учит паттерны экспертов БЕЗ необходимости опыта (cognitive load theory).
2. **Расширение репертуара** — даже эксперты учат новые паттерны.
3. **Синтез** — распознать тип проблемы → применить решение → комбинировать под новую задачу.

Вывод: **сначала worked examples (готовые архитектуры), потом синтез** — прямой аналог scaffolding-модели.

### 1.4. Worked examples vs problem solving (Sweller, cognitive load theory)
- **Worked-example effect**: новички, изучавшие готовые решения, учатся лучше, чем сразу решавшие сами (когнитивная нагрузка идёт на схемы, а не на удержание).
- **Критично:** работает только на ранней стадии. По мере экспертизы — «expertise reversal effect», нужно переключаться на problem solving.
- Оптимум — **чередование «example → problem» пар**.

→ Противоречит наивному «generation > reading всегда». Для **новой** темы SD сначала worked example, потом генерация. **Scaffolding для дизайна стартует ВЫШЕ, чем для кода.**

### 1.5. Почему «думать вслух»
**Think-aloud protocol** — механизм оценки и обучения. В SD нет «правильного» артефакта → рассуждение вслух это **единственный наблюдаемый сигнал**. Скилл должен **активно требовать вербализации** («почему очередь, а не прямой вызов?») и оценивать её, а не схему.

---

## 2. МЕТОДИКИ ПРЕПОДАВАНИЯ

### 2.1. Структура System Design интервью (де-факто формат оценки)
Каноническая версия (~45 мин, Hello Interview):

| Фаза | Время | Что делать |
|---|---|---|
| **Requirements** | ~5 мин | Функц. (топ-3) + нефункц. (квантифицированные: «search < 500ms»), CAP-выбор |
| **Core entities** | ~2 мин | Основные объекты (не полная схема) |
| **API / interface** | ~5 мин | REST-эндпоинты; auth из токена |
| **High-level design** | ~10-15 мин | Компонентная архитектура. «Не наслаивай сложность рано» |
| **Deep dive** | ~10 мин | Итерации по нефункц. требованиям, bottlenecks |

→ Готовый **скелет задания и рубрики**: каждая фаза = трекаемая компетенция.

### 2.2. Как преподают в курсах
- **Grokking (DesignGurus/Educative)** — case-based, problem-oriented (16 задач, 22 урока про trade-offs). Для практики/интервью.
- **ByteByteGo (Xu)** — theory-first, много диаграмм, «почему приняты решения». Для общего понимания.
- **MIT 6.824/6.5840** — case studies статей + инкрементальные labs (реализуют KV-store на Raft пошагово). Урок: разбор кейсов + усложняющиеся задачи.

### 2.3. «Начни просто, потом масштабируй»
Центральный приём: *«Start simple, design for scale, evolve iteratively.»* Классика — «zero to millions». **Сократический вариант (сильнейший):** *«Начни с наивного подхода, всплыви проблемы по одной, рефактори — пока решение не станет единственным логичным выводом. Ты чувствуешь, что открываешь его сам.»* → прямой аналог Generation > Reading и Discovery wow. ~80% времени на первый рабочий дизайн, остаток — улучшения.

### 2.4. Обратная связь по дизайну (КЛЮЧЕВОЕ)
Парадигма trade-off. Фреймворк оценки решения:
1. **Evaluation** — плюсы/минусы каждого выбора
2. **Quantification** — оцифровать (latency, throughput, cost)
3. **Clear rationale** — учтены все факторы
4. **Informed decision** — выбор под главные цели
5. **Adaptability** — готовность пересмотреть

**Ось прогресса junior→senior:** *«Junior identifies WHERE the trade-off is; senior CHOOSES the trade-off, justifies it, and names the techniques.»* → Формула фидбека: **«ты нашла развилку — а какой путь выбрала и почему?»** Совмещается с `feedback` (процессная похвала + коррекция как вопрос про trade-off).

### 2.5. Whiteboarding / диаграммы
Диаграмма — **инструмент разговора, не цель**. Повышает self-efficacy. **C4 model** (контекст→контейнеры→компоненты→код) тренирует «думать слоями». Whiteboarding — отдельный обучаемый навык.

---

## 3. ОЦЕНКА ПРОГРЕССА

### 3.1. Прокси-сигналы (нет компилятора)
Качество рассуждения вслух (главный) · движение по фазам без подсказок · проактивность (сам поднимает failure/мониторинг) · глубина в 1-2 областях с примерами.

### 3.2. Рубрика junior vs senior (каркас трекинга)
| Измерение | Junior/Mid | Senior | Staff+ |
|---|---|---|---|
| **Breadth** | проверяют базу | владение презюмируется | фокус на стратегию |
| **Depth** | академическое ок | глубина в ~2 областях + опыт | несколько + thought leadership |
| **Proactiveness** | ведёт ранние фазы | сам видит ограничения | ведёт всё «as a peer» |

Веса фаз: requirements ~10-15%, estimation, architecture, trade-offs, failure-handling.

### 3.3. 9 КОМПЕТЕНЦИЙ ДЛЯ BKT-ТРЕКИНГА (аналог qa_competencies)
1. **requirements_clarification** — уточняет до рисования, делит функц/нефункц
2. **estimation_skill** — back-of-envelope: RPS, storage, оцифровка
3. **knowledge_of_components** — знает блоки (LB/CDN/кеш/очередь/типы БД) и когда применять
4. **tradeoff_reasoning** — выбирает и обосновывает, не только находит развилку
5. **scalability_thinking** — «start simple → scale», находит bottlenecks
6. **failure_thinking** — SPOF, redundancy, blast radius
7. **data_modeling** — выбор БД под CAP-профиль
8. **communication_thinkaloud** — вербализует, ведёт диаграммой
9. **proactiveness_driving** — поднимает темы сам (**главный маркер уровня**)

Ложатся на BKT (`p_known` на компетенцию) + фазы интервью (каждая бьёт по 2-3).

### 3.4. Типичные ошибки новичков (stealth-диагностика)
- **Over-engineering** — под все сценарии сразу (нарушение YAGNI)
- **Прыжок в детали без requirements** — рисует, не поняв задачу
- **Забыть estimation** — нет RPS/storage
- **Не думать про failure** — игнор краша/partition
- **Игнор нефункциональных** — забывает security/cost/maintainability
- **Технология без обоснования** — «возьмём Cassandra», без «почему»

Каждая ошибка → понижение `p_known` соответствующей компетенции (аналог qa-diagnostics).

---

## 4. ПРАКТИКА И ЗАДАЧИ

### 4.1. Хорошее задание
Open-ended система · инкрементальная сложность (слоями) · сократическая подача (наивно → проблема → рефактор) · тайм-бокс по фазам · завершается обоснованием trade-offs.

### 4.2. Spaced repetition для фактов
SD имеет большой пласт **фактического знания** (помнить, не выводить). Primer включает Anki-деки. Что повторять:
- **Latency numbers** (Jeff Dean)
- **«Когда какая БД»** (SQL vs NoSQL, CAP-профили: Cassandra=AP)
- **CAP-trade-offs** (что жертвуем при partition)
- **Availability numbers** (девятки → минуты), powers of two
- **Компонентные дефолты** (когда CDN/очередь/кеш, паттерны репликации/шардинга)

→ Подключается к `spaced-review` (SM-2), новый тип item «факт System Design».

### 4.3. Drill back-of-envelope
Estimation — навык, требующий повторения. Опорные числа запомнить через spaced repetition. Drill: sirupsen.com/napkin, «Computers Are Fast». Принцип: считать **только метрики, влияющие на дизайн**. Формат: короткие частые «прикидки» — идеально для warm-up сессии.

### 4.4. Разбор существующих архитектур (worked examples в дикой природе)
Engineering blogs = worked examples реального масштаба: **Netflix, Uber, Discord** (эволюция хранения до триллионов сообщений), Instagram, Google. Методика: не читать, а **извлекать trade-offs** — «почему выбрали это под их требования».

---

## 5. РЕСУРСЫ

**Задачи/симуляция:** Hello Interview (фреймворк, рубрики, «System Design in a Hurry»), Grokking (16 задач), system-design-primer (8 задач + Anki), mock (Pramp, Exponent, interviewing.io).

**Диаграммы:** **Excalidraw** (hand-drawn, ноль порога, имитирует whiteboard — лучший для скорости; в среде есть Excalidraw-MCP → генерировать reference-диаграммы программно), draw.io (швейцарский нож), FigJam, Lucidchart. Нотация: C4 model.

**Reference-архитектуры:** Netflix/Uber/Discord/Google blogs, ByteByteGo Case Studies, GeeksforGeeks System Design.

---

## ГЛАВНЫЕ ВЫВОДЫ ДЛЯ ДИЗАЙНА СКИЛЛОВ

1. **Фидбек ≠ «правильно/неправильно».** Парадигма trade-off: «ты нашла развилку — какой путь выбрала и обосновала?». Junior находит, senior выбирает+обосновывает — ось прогресса.

2. **Scaffolding для дизайна стартует ВЫШЕ, чем для кода.** Cognitive load (Sweller): сначала worked example / сократический разбор, потом генерация. «Generation > Reading» — после первых схем. Чередовать example→problem.

3. **Трекать 9 компетенций** через BKT. Каждая фаза интервью бьёт по 2-3. **Proactiveness — главный маркер уровня.**

4. **Think-aloud — основной наблюдаемый сигнал.** Требовать вербализацию, оценивать рассуждение.

5. **Два типа практики:** (а) drill фактов через spaced repetition (latency, «когда БД», CAP); (б) open-ended задачи с инкрементальной сложностью и тайм-боксами по фазам.

6. **Stealth-диагностика по ошибкам** (over-engineering, прыжок в детали, забытая estimation, нет failure thinking, технология без обоснования) → понижает `p_known`.

7. **Сократическая подача** (наивно → проблема → рефактор) — ученик открывает архитектуру сам. Масштабирование Discovery-принципа на System Design.

---

## ИСТОЧНИКИ (ключевые)
- Hello Interview: delivery framework, «what is expected at each level», CAP theorem
- DesignGurus: trade-offs, step-by-step, rubric, FAANG by level
- Cognitive Load / Worked-example: Sweller 1988 (Wiley), ERIC PDF, Wikipedia
- system-design-primer (GitHub donnemartin)
- ByteByteGo: scale zero to millions, back-of-envelope, top-9 engineering blogs
- MIT 6.5840, Think-aloud protocol (Wikipedia), C4 model (IcePanel)
- napkin math (sirupsen.com), Inoculating Novice Designers (ASEE PDF)
