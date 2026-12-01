# SDLC workflow — политика этапов, гейтов и человеческих решений (единственный источник)

Единственный источник workflow-содержимого. Механика (JSON-схемы, хеши, события, формат Issue, формулы метрик) живёт в детерминированных инструментах `.opencode/sdlc/sdlc` и в `docs/architecture-v1.1.md`; параметры — в `.sdlc/config.json`. Роль `.opencode/agents/sdlc-orchestrator.md` — только роль и полномочия с указателем на §1.2. Команда `.opencode/commands/sdlc.md` — только вход. Workflow-содержимое здесь не дублируется. Не создаются: движок, парсер задачи, БД, GUI, плагин, Jira/MCP-адаптеры, универсальный каталог отчётов, `.sdlc/archive` оркестратора, исключения из манифеста проверок.

## 0. Входной контракт (F-07/F-30)

Каноническая фраза входа (RU-строка дословно едина в SKILL §0, команде, архитектуре §Контракт, README §Запуск, сценариях §канон; EN-файлы — помеченный перевод):

«Активное изменение (running|waiting-human|stopped|blocked): `/sdlc` без аргументов возобновляет текущий процесс (второй процесс не создаётся — T15); `/sdlc <файл задачи>` отклоняется в любом из активных статусов (тот же или другой файл — одинаково), состояние и снимок не меняются, событие rejection-entry, человеку — активный runId и команда восстановления. Свободный вход только при отсутствии активного изменения (ready|completed): `/sdlc <файл задачи>` — новое изменение; `/sdlc` без активного изменения — blocked + вопрос человеку. stopped и blocked — активные состояния (запрет нового запуска в обоих, F-07 поправка).»

Файл задачи содержит `id`, `title`, `description` и построчные критерии приёмки. `Init` читает его явно (без программного парсера), нормализует снимок и передаёт в `state init`; инструмент вычисляет `snapshotHash`. `source.type` — `markdown`, `ref` — относительный путь управляющего checkout. Нет критериев, `ref` вне checkout, неоднозначность — `blocked` + человек. Снимок и его хеши дальше читаются только из state; исходный файл стадиями не перечитывается. Согласования привязываются инструментом к актуальным хешам/SHA, а не к `retrievedAt`.

## 1. Состояние, восстановление, публикация

### 1.1 Состояние принадлежит инструментам

- Единственный способ читать/менять workflow-поля — команды `sdlc state`, `sdlc gate`, `sdlc review`, `sdlc findings`, `sdlc evidence`, `sdlc metrics`, `sdlc publish`, `sdlc audit`. Прямое редактирование `state.json`/`events.jsonl`, ручной расчёт хешей, метрик и ручная публикация Issue запрещены. `telemetry emit` — только opt-in техническая телеметрия и не влияет на workflow.
- Перед решением перечитай `state read --summary`; не переиспользуй старый `revision`/op. Каждая мутация — одна типизированная операция с `--expected-revision` и `--idempotency-key`.
- `stateDir` — абсолютный путь управляющего checkout `/.sdlc`, git-ignored; состояние не коммитится. `worktree`/`stateDir` не публикуются.
- `state validate --repair-safe` — только восстановление outbox/journal; не создаёт approvals и не переписывает историю.
- `events.jsonl` append-only. Исторические доказательства не редактируются задним числом; корректировка — новое событие с пометкой supersession, затем фактическая проверка сейчас.

### 1.2 stopped / waiting-human / blocked / resume — единственный полный текст (F-33)

- `waiting-human`: блокирующий вопрос уже задан в живой сессии. `pendingAction` записывается до вопроса.
- `stopped`: долговременная остановка в человеческой контрольной точке (grill-me, согласование спецификации/границ, приёмка, решения по находкам, лимит, явная остановка). Переживает перезапуск. Пока `stopped` — ноль побочных эффектов разработки: не коммитить, не пушить, не делегировать ревью, не менять стадию, не публиковать проекцию без гейта. Счётчики и лимиты не сбрасываются. Публикация проекции контрольной точки — записанное исключение при согласованном канале, без продолжения разработки.
- `blocked`: неустранимая ошибка или неоднозначность фактов (ветка/worktree/SHA/Issue/issueRef/сессия не сходятся; пустой итоговый манифест; неотмеченная модель; границы не зафиксированы; повторные проверки без coverage). Выход только человек: блокирующий вопрос, решение записывается approval (`scope=question|blocked-exit`, `snapshotHash`), вопрос повторяется без дублей Issue/PR, побочные эффекты идемпотентны, счётчики не сбрасываются.
- `completed`: терминальное состояние после Verify/Done; не `stopped`.

`Resume` (`/sdlc` без аргумента) сверяет факты раньше состояния — состояние не доказательство; эффект мог произойти до записи:

1. `running|waiting-human` → второй процесс не создаётся, восстанавливается текущий.
2. `stopped` → контрольная точка `pendingAction.kind`: Init не перезапускается, снимок не перечитывается без `/sdlc <файл>`; Issue по `runId` в заголовке один; PR по head branch переиспользуется; проверки повторяются только затронутые после исправлений; расхождение `issueRef` с поиском → `pendingAction restore-issue` + `blocked` + человек.
3. `blocked` → только выход человека, записанный approval.
4. Активное состояние + `/sdlc <файл>` → отказ по канону §0; состояние и снимок не меняются.
5. Сбой внешнего сервиса ≠ `stopped`: `publication.retry` отдельно от `pendingAction`, стадия та же, устаревание явное, повтор без дублей.
6. Неизвестная живость сессии → эвристика времени + человек; это не гарантия.

Порядок восстановления: `state validate --repair-safe` → `state read --summary` → при stale/failed `publish sync` → `evidence validate --for <stage>` → продолжить с контрольной точки. Сверяются ветка/worktree/SHA, `main` чист и `baseSha==main`, файлы проверок в worktree, один Issue по `runId`, PR по head branch, известные sessionID, непустой манифест и coverage. Действия идемпотентны; при неоднозначности — `blocked`, не угадывать.

### 1.3 Публикация и гейт видимости

- До согласования канала (`visibilityAgreedAt` null) любой gh WRITE запрещён. Разрешено только чтение метаданных видимости. Вопрос видимости задаётся TUI-only: `gate ask --kind visibility --publish never`; ответ человека записывает `gate answer` с `scope=visibility`.
- После согласования на каждой контрольной точке вызывай `publish sync`. Инструмент сам применяет allowlist, redaction, маркеры, read-back фактического содержимого, идемпотентность и переиспользование Issue/PR. Body — текущее состояние, comments — история; open question публикуется с текстом, вариантами, последствиями и ссылками.
- State пишется до внешнего эффекта. Сбой публикации не теряет человеческий вопрос: `publication.state=stale|failed` и `publication.retry` отдельно от `pendingAction`. `publication.state != current` блокирует смену стадии.
- `/api/config` не вызывается. Модель делегирования проверяется только по `/api/session/<id>`; самоописание модели не доказательство. Несовпадение → `blocked` + повторное делегирование новой сессией с явной моделью.

### 1.4 Человеческие гейты

- Перед вопросом вызови `gate ask`. Если `ask_allowed=false`, вопрос не задавай. Вопрос человеку задаётся блокирующим question-инструментом OpenCode; ответ приходит только от человека.
- `gate answer` записывает решение; инструмент проверяет kind, допустимый scope, decision, option и актуальные evidence/bindings, отклоняет конфликтующий повтор. Не отвечай за человека и не считай молчание одобрением.
- Соответствие kind → scope: `visibility` → `visibility`; `question` → `question` или `blocked-exit`; `approval` → `spec+boundaries`; `acceptance` → `acceptance`; `merge` → `merge`; `limit-exhausted` → `limit-exhausted`; `findings-decision` и `verification` — только человеческое событие (approvals по находкам создаёт `findings decide`).
- Решения по находкам (`fixed`+SHA, `rejected`+обоснование, `accepted-risk` с waiver), видимость канала, приёмка, merge и ручная проверка результата — только человек.
- Лимиты `maxSpecReReviews`/`maxCodeReReviews` не сбрасываются. Исчерпание — остановка + пакетный вопрос человеку; waiver `limit-exhausted` связывает gates, findings и evidence одним `approvalId`.

## 2. Стадии и переходы

Инструменты не выбирают следующую стадию; переход делает оркестратор по этой таблице. Переход стадии — только `state apply --op set_stage`; после любой мутации перечитай summary. Текстовое заявление агента никогда не является переходом — только записанное доказательство (SHA, exit code, sessionID, reportRef/hash, approval, publication state).

| Стадия | Действия | Выход / доказательство |
|---|---|---|
| Init | `state init`; `gate ask --kind visibility --publish never`; сверить `baseBranch=main` и чистый `main`, `baseSha`, worktree, существование `prompts.*`, непустой разбираемый `checksManifest` с `mandatorySource`, `issueRef` по `runId` | state v2 + snapshotHash в событии; visibility-вопрос; при неоднозначности — `blocked` |
| Plan | делегировать planning с явной моделью; `state apply record_session`; grill-me через `gate ask question`/`gate answer`; прочитать проектный plan и релевантные артефакты | sessionID, fileRefs, plan-артефакт, ответ человека |
| Review spec | `review authorize --kind spec`; новая независимая сессия; `state apply record_session` (review); `findings import`; `publish sync` | authorization, review entry с reportRef/hash, импортированные findings |
| Spec approval | `gate ask approval`; `gate answer` с `scope=spec+boundaries` | инструмент сам фиксирует `specRef/specTextHash/specHash/testBoundaries/testBoundariesHash`; пустые/незафиксированные границы → `blocked` |
| Implement | делегировать implementation; `state apply record_session`; продуктовые задачи/тесты; коммит только после успешных проверок | sessionID, коммит `verifiedSha`, diff |
| Checks | вход: манифест непуст/разбираем, у каждой записи есть `mandatorySource`, команды и файлы существуют (exit 0 ещё не требуется). Выполнить точные строки манифеста в worktree обёрткой `cmd; echo EXIT=$?`; `state apply record_check` на каждую запись (`coverageOf`), exit 0 на `verifiedSha=HEAD` | событие `checks-manifest-entry`, затем coverage-матрица; ad-hoc/текст/env-skip/unparseable → `blocked`; exit≠0 → исправления и повтор только затронутых |
| Acceptance | `gate ask acceptance`; `gate answer` с `acceptedCommitSha` | approval `scope=acceptance`; инструмент требует текущий HEAD и фиксирует SHA |
| Review code | `review authorize --kind code`; новая независимая сессия; read-only продуктового кода; отчёт только в проектном месте с machine-readable findings-блоком; `state apply record_session`; `findings import`; `publish sync` | authorization, отчёт reportRef/hash, post-review продуктовые пути чисты и HEAD не сдвинут, findings импортированы |
| Resolve | `gate ask findings-decision`; `gate answer`; `findings decide` по каждой находке; исправления в исходной сессии реализации; повтор затронутых проверок; новая независимая сессия ревью | решения человека (`decidedBy=human`), fix SHA/waiver approval, новый review attempt; счётчики не сбрасываются |
| Re-acceptance | повторить `gate ask acceptance`/`gate answer`, если после приёмки изменился продуктовый результат | новый `acceptedCommitSha`; service-пути из `acceptance.dotIgnorePaths` не инвалидируют приёмку |
| Finalize | `evidence validate --for finalize --write`; `state apply --op set_finalize`; commit/push только рабочая ветка; создать PR в репозитории origin worktree (owner/repo проверяется до push); `state apply --op set_pr`; `publish sync` | evidence pass, `finalizeSha` (или `acceptedCommitSha` без финализационного коммита), PR; продуктовый diff вне `.sdlc`/dotIgnorePaths пуст; merge не выполняется |
| Merge | `gate ask merge`; человек выполняет merge; `gate answer` с `mergeSha`; `evidence validate --for verify`; `state apply --op set_stage verify` | approval `scope=merge`, инструмент read-only сверяет GitHub: `state=MERGED` и `mergeCommit.oid=mergeSha`; несовпадение → `blocked` |
| Verify/Done | `gate ask verification`; человек проверяет результат; `gate answer`; `evidence validate --for done`; `publish sync`; `state apply --op set_stage done`; `metrics collect --write`; `publish sync`; `audit bundle` | подтверждённая ручная проверка, evidence pass, publication current, `status=completed`, финальный audit bundle после последней мутации state/events |

Порядок без циклов: любая мутация или человеческий гейт → `publish sync` → `state apply set_stage` (guard читает уже актуальную публикацию) → `publish sync` новой стадии. Не требуй публикации стадии до её записи и не публикуй в обход `publish sync`. Проверки, findings и evidence не публикуют сами; публикация — только контрольные точки и решения человека.

## 3. Делегирование и нативные механизмы

- Делегирование — нативный subagent `general` с явной моделью из `models.*`; sessionID сохранять немедленно, resume по нему. Одна независимая новая сессия на каждую попытку ревью.
- Ревьюер read-only по продуктовому коду; входы — снимок, спецификация, `verifiedSha`+diff, проектный `review-code.md`; писать отчёт можно только в проектное место; после ревью продуктовые пути чисты и HEAD не сдвинут, иначе ревью недействительно.
- `cwd` делегирования — worktree; `stateDir` абсолютный и не зависит от move; после делегирования сверять `git -C <worktree>`.
- Worktree — нативный `worktree_create` при доступности, иначе документированный git-fallback; `baseBranch=main` чист.
- Issue искать по `runId` в заголовке; PR переиспользовать по head branch; `issues.repository` и `pr.repository` (origin worktree) — разные сущности, owner/repo проверять до push.
- `/api/config` не вызывается; модель только из `/api/session/<id>`.

## 4. Границы и установка

- MVP не расширяется: никакого движка/БД/GUI/плагина/парсера задачи/Jira-MCP/адаптеров/источников/install.sh/универсального каталога отчётов/`.sdlc/archive` оркестратора/исключений манифеста. Глобальная конфигурация OpenCode не меняется.
- Установка — копия `.opencode/` + `.sdlc/config.json` + `.sdlc/.gitignore` + корневые gitignore-записи (merge без перезаписи; конфликт имён — человек). Состояние, events, archive, lock, telemetry, audit и `*.tmp` git-ignored и не коммитятся.
- Целевой учебный проект и исторические доказательства run-001 не изменяются сборкой. Проектные `docs/prompts/*.md`, отчёты ревью, архив — принадлежат проекту.
- Merge выполняет только человек; оркестратор никогда не merge. Молчание не одобрение; отвечать за человека запрещено.
- `telemetry emit` необязателен и opt-in: он не является доказательством, не публикуется, не блокирует workflow и не содержит промптов/исходного кода/секретов. Langfuse и OpenCode DB adapter не реализуются в V1.1.
- Статус готовности: «готов к приёмочным испытаниям A1–A18; к пилоту не готов до подписанных A1–A18 и критических испытаний восстановления». AUTO-VERIFIED только исполненные примитивы; исторические утверждения не переписываются задним числом.
