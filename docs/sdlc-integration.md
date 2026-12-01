# Интеграция SDLC Orchestrator V1.1 в проект

Документ описывает только проектные особенности и правила совместимости. Общая политика стадий, гейтов и человеческих решений живёт в `.opencode/skills/sdlc-workflow/SKILL.md` и здесь не повторяется. Параметры — в `.sdlc/config.json`. Ручной процесс без `/sdlc` сохраняется.

## Идентификаторы

- Имя изменения OpenSpec (kebab-case) = `id` файла задачи = `runId` запуска. Оркестратор передаёт его в `state init --run-id <change>`.
- Это обязательное проектное соглашение: `acceptance.dotIgnorePaths` раскрывает `<runId>` из state, поэтому без совпадения `runId` с именем изменения пути `openspec/changes/<runId>/**` и `docs/reviews/<runId>/**` не совпадут с фактическими.
- Проверка `node scripts/sdlc-planning-manifest.mjs verify` падает, если `state.runId` и `change` в манифесте различаются.
- Рабочая ветка — ветка изменения; PR создаётся в origin проекта (`d-medvedev/ai-sdlc-project-448`), Issue — в `d-medvedev/sdlc-orchestrator`. Это разные репозитории.

## Вопросы человеку

- В режиме `/sdlc` существенные вопросы человеку задаёт оркестратор, а не субагенты. Для интервью используется скилл `grill-me` (он передаёт работу `grilling`), а фиксация вопроса и ответа — через `sdlc gate ask` / `gate answer`.
- Планировщик возвращает открытые вопросы оркестратору вместе с вариантами и рекомендацией. Он не задаёт вопросов человеку напрямую.
- Ответы человека должны быть внесены в `proposal.md`, `design.md`, `tasks.md` и дельту `specs/` до первого spec-ревью. Если ответ меняет артефакты после ревью, манифест пересобирается, а spec-ревью повторяется в пределах `maxSpecReReviews`.
- В ручном режиме правило AGENTS.md «не задавай уточняющих вопросов» продолжает действовать: планировщик фиксирует разумные допущения явно.

## Границы тестирования

- Границы согласуются до реализации, на гейте `approval` со scope `spec+boundaries`.
- Формат записи: `boundary:<kind>:<value>`, где `kind` — `check-command`, `include-path`, `exclude-path`, `dataset` или `env`. Как минимум одна запись `boundary:check-command:<command>` должна дословно совпадать с командой из `checks` в `.sdlc/config.json`.
- Планировщик предлагает границы в `design.md`/`tasks.md`; оркестратор передаёт их в evidence гейта.
- Скилл `tdd` требует подтвердить швы до первого теста. В режиме `/sdlc` записанные `taskSnapshot.testBoundaries` уже являются этим подтверждением: исполнитель использует их и не задаёт вопрос повторно. Если границ нет, исполнитель останавливается и возвращает это оркестратору, а не спрашивает человека. В ручном режиме вопрос TDD-скилла остаётся обязательным.

## Ревью

- Каждая попытка ревью выполняется в отдельной независимой сессии `general` с явной моделью `models.review`; ревьюер read-only по продуктовому коду и согласованным артефактам.
- Отчёт попытки: `docs/reviews/<runId>/attempt-<N>.md`. Предыдущие попытки не перезаписываются.
- В начале отчёта обязателен machine-readable блок `<!-- sdlc:findings {...} -->` по контракту `.opencode/sdlc/templates/review-report.md`. Без блока `sdlc findings import` вернёт `E_FINDINGS_UNSTRUCTURED`.
- Ревьюер не меняет продуктовый код и согласованные спецификации, не коммитит, не архивирует и не принимает решения по находкам. Решения принимает человек через оркестратор (`sdlc findings decide`).
- Итоговый проектный отчёт `docs/reviews/<runId>/final.md` формируется на основании зафиксированных решений и импортированных находок. Он не заменяет отчёты попыток.
- Формат итогового отчёта: список попыток с verdict и ссылками на `attempt-<N>.md`; таблица находок с severity, решением человека (`fixed` с `fixSha`, `rejected` с обоснованием, `accepted-risk` с waiver), ссылкой на `approvalId`/`waiverApprovalId`; итог по серьёзностям и явное указание, что все находки закрыты или приняты человеком.
- Существующий агент `.opencode/agents/change-reviewer.md` остаётся для ручного процесса. В `/sdlc` он не используется: оркестратор делегирует независимую сессию `general` по `docs/prompts/review-spec.md` или `docs/prompts/review-code.md`.

## Привязка согласования к планирующим артефактам

Фактический контракт V1.1 хеширует только один файл `taskSnapshot.specRef` (`specTextHash`) плюс `testBoundaries` (`specHash`). Полной привязки набора файлов ядро не обеспечивает, поэтому проект добавляет проверяемую обёртку без изменения ядра.

1. После финализации планирующих артефактов и ответов человека планировщик выполняет:
   ```bash
   node scripts/sdlc-planning-manifest.mjs write <change>
   ```
   Скрипт собирает `docs/planning/<change>/approval-manifest.json`: sha256 для `proposal.md`, `design.md`, `tasks.md` и всех `specs/**/*.md`, а также агрегатный `aggregateSha256`.
2. На гейте `approval` в evidence передаётся `specRef` = `docs/planning/<change>/approval-manifest.json`. Инструмент считает `specTextHash` по байтам манифеста; `specHash` связывает манифест и границы. Пример evidence:
   ```json
   {
     "specRef": "docs/planning/<change>/approval-manifest.json",
     "testBoundaries": [
       "boundary:check-command:make test",
       "boundary:include-path:src/domain/access.ts",
       "boundary:exclude-path:src/components/"
     ]
   }
   ```
   Каждая запись `boundary:check-command:` должна дословно совпадать с командой из `checks`.
3. В `checks` включена команда:
   ```bash
   node scripts/sdlc-planning-manifest.mjs verify
   ```
   Она читает `state.runId` и `taskSnapshot.specRef`, пересчитывает sha256 каждого артефакта, проверяет агрегат, отсутствие лишних/пропавших нормативных файлов и совпадение `runId` с именем изменения. После архивирования скрипт находит те же байты в `openspec/changes/archive/*-<change>/`.
4. Любое изменение планирующего артефакта после согласования ломает проверку. Это делает привязку проверяемой, но не превращает её в криптографическую гарантию ядра: сам инструмент V1.1 видит только хеш файла манифеста, а соответствие манифеста артефактам обеспечивает проектная проверка. Вне активного run (нет `.sdlc/state.json`) проверка возвращает `skipped: true`, чтобы не ломать обычные CI-прогоны ветки; в `/sdlc` state существует всегда, поэтому пропуск не скрывает расхождение.

## Обязательные проверки и зависимости

Проверки из `.sdlc/config.json`:

| Команда | mandatorySource |
|---|---|
| `make test` | `AGENTS.md#команды-проверок` |
| `make lint` | `AGENTS.md#команды-проверок` |
| `make lint-arch` | `AGENTS.md#команды-проверок` |
| `make build` | `AGENTS.md#команды-проверок` |
| `openspec validate --all --strict` | `AGENTS.md#команды-проверок` |
| `node scripts/sdlc-planning-manifest.mjs verify` | `docs/sdlc-integration.md#привязка-согласования-к-планирующим-артефактам` |

В новом worktree каталог `node_modules` отсутствует, потому что он git-ignored. Цели `make test`, `make lint`, `make lint-arch` и `make build` зависят от цели `deps`, которая выполняет `npm ci` при отсутствии `node_modules`. Поэтому обязательная проверка не пропускается и не падает из-за неустановленных зависимостей. `openspec` — внешний CLI, не npm-зависимость проекта.

## Финализация и архивирование

- Финализация использует штатный `openspec-archive-change`: дельта переносится в `openspec/specs/`, каталог изменения перемещается в `openspec/changes/archive/<date>-<change>/`.
- Архивирование выполняется в финализационном коммите после acceptance. Перед `state apply set_finalize` все проверки выполняются заново на HEAD финализационного коммита и записываются через `state apply record_check`; иначе coverage относится к прежнему HEAD.
- Финализатор проверяет: дельта перенесена в базовые спеки, в `openspec/specs/` нет новых продуктовых требований помимо дельты, `openspec validate --all --strict` проходит, отчёты попыток и итоговый отчёт сохранены.
- `acceptance.dotIgnorePaths` содержит только сервисные пути архивирования и отчётов:
  - `.sdlc/**` — состояние и служебные файлы;
  - `docs/reviews/<runId>/**` — отчёты ревью;
  - `openspec/changes/<runId>/**` — удаляемые активные артефакты изменения;
  - `openspec/changes/archive/**` — появляющиеся архивные артефакты;
  - `openspec/specs/**` — штатный перенос дельты в базовые спецификации.
- Продуктовые пути (`src/**`, тесты, `rules/**`, `Makefile`, конфигурация проверок) не исключены. Изменение в них после acceptance требует повторной приёмки.
- Семантика glob в инструментах V1.1 — Python `fnmatch.fnmatch`, где `*` и `**` матчат `/`; поэтому `docs/reviews/<runId>/**` покрывает вложенные каталоги, а `openspec/changes/<runId>/**` — всё подкаталоги изменения. Это проверено тестом на фактических путях проекта.

## Git, commit/push, merge

- Запуск `/sdlc` даёт разрешение `run-permission` на commit/push рабочей ветки в пределах V1.1. Отдельный гейт на push не требуется.
- Push только рабочей ветки; `main` не пушится. Owner/repo origin проверяется до push/PR.
- Merge выполняет исключительно человек. Оркестратор не выполняет merge и не отвечает за человека.

## Ручной процесс

Все правила выше действуют только в режиме `/sdlc`. Ручной процесс сохраняет прежние инструкции AGENTS.md и `docs/prompts/*.md`: можно по-прежнему работать через `openspec-propose`, `openspec-apply-change`, `tdd` и агент `change-reviewer` с отчётом `docs/reviews/<change>.md`.
