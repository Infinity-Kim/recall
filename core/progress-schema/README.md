# progress/ — состояние ученика

«Анкета» ученика. Всё, что среда знает о прогрессе, — здесь в JSON. Ученик может открыть и прочитать любой файл (принцип автономии, SDT).

## Контракт файлов

| Файл | Кто пишет | Кто читает | Инвариант |
|---|---|---|---|
| `profile.json` | `onboarding`, `session-flow`, `reflect` | все скиллы | XP/level согласованы; `learner_profile` задан после онбординга |
| `scaffolding_level.json` | `reflect`, `review`, `scaffolding` | `feedback`, `scaffolding` | 1 ≤ level ≤ 5 |
| `spaced_review.json` | `reflect`, `quiz-master` | `session-flow`, `quiz` | `next_review ≥ introduced` |
| `competencies.json` | `diagnostics`, `review` | `learn`, `practice`, `scaffolding` | 0 ≤ `p_known` ≤ 1 |
| `mistakes_log.json` | `feedback`, `critique` | `learn`, `diagnostics` | append-only |
| `attention_metrics.json` | `session-flow`, `attention-monitor` | `attention-monitor` | rolling window 14 |
| `reflection_log.json` | `reflect` | архив | append-only |
| `completed_lessons.json` | `learn` | `session-flow` | уникальные `lesson_id` |
| `solved_challenges.json` | `practice` | `status` | append-only |

## Две модели обучения — не путать
- **BKT** (`competencies.json`) — для **умений/компетенций** области. Движок — скилл `diagnostics`. Ключи зависят от домена.
- **SM-2** (`spaced_review.json`) — для **фактов** области. Движок — скилл `spaced-review`.

## Профиль ученика (ядро recall)
`profile.learner_profile` (из опроса `onboarding`) модулирует тон, scaffolding, фидбек, геймификацию. Детали — `.claude/skills/onboarding/references/profiles.md`. Профиль уточняется по ходу: наблюдения важнее демографии.

## Правила обновления
1. Атомарно (читай → мутируй → пиши целиком).
2. Append-only файлы не переписываются задним числом.
3. Несколько писателей в один файл → merge, не перетирая.
4. Нарушение инварианта — НЕ исправлять молча, сообщить ученику.
