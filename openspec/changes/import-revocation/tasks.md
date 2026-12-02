# Tasks

Границы тестирования (согласуются на гейте `approval`, здесь — предложение):

- `boundary:check-command:make test`
- `boundary:check-command:make lint`
- `boundary:check-command:make lint-arch`
- `boundary:check-command:make build`
- `boundary:check-command:openspec validate --all --strict`
- `boundary:check-command:node scripts/sdlc-planning-manifest.mjs verify`
- `boundary:check-command:node scripts/sdlc-verify-base-specs.mjs verify`
- `boundary:include-path:src/app/import-conflicts.ts`
- `boundary:include-path:src/app/import-conflicts.test.ts`
- `boundary:include-path:src/app/permissions.ts`
- `boundary:include-path:src/app/permissions.test.ts`
- `boundary:include-path:src/app/index.ts`
- `boundary:include-path:src/app/index.test.tsx`
- `boundary:include-path:src/components/ConfigTransfer.tsx`
- `boundary:include-path:src/components/App.test.tsx`
- `boundary:include-path:src/components/Permissions.test.tsx`
- `boundary:include-path:src/components/import-revocation.test.tsx`
- `boundary:exclude-path:src/domain/access.ts`
- `boundary:exclude-path:src/domain/model.ts`
- `boundary:exclude-path:src/app/config-file.ts`
- `boundary:exclude-path:src/app/storage.ts`
- `boundary:exclude-path:src/components/PermissionsPanel.tsx`
- `boundary:dataset:поверх seedConfig из src/app/seed.ts создаётся временное разрешение Анны Беловой на «Репозиторий» с интервалом 2026-12-02T06:00:00.000Z–2026-12-02T15:00:00.000Z (09:00–18:00 Europe/Moscow) и отзывом 2026-12-02T09:00:00.000Z (12:00); моменты 2026-12-02T08:00:00.000Z (11:00) и 2026-12-02T10:00:00.000Z (13:00)`
- `boundary:env:часы не читаются; момент расчёта и evaluation-time задаются явно; в тестах компонентов пояс фиксирован Europe/Moscow, результат не зависит от пояса машины`

Порядок TDD: каждый цикл — Red (падающий тест на одно поведение) → Green (минимальная реализация) → Refactor. Если поведение уже реализовано предыдущим циклом, тест добавляется и сразу проходит; ломать реализацию искусственно не нужно.

Согласованные решения человека внесены в `design.md` и дельты до первого spec-ревью: идентичность — 1B (субъект + сервис + обе границы после нормализации UTC, `id` не участвует); конфликты — 2A («липкий» отзыв, более ранний момент побеждает, остальное из файла); наблюдаемость — 3C (`import-corrections` и `import-correction-<permissionId>`, `import-status` без изменений); границы — 4A (переносится только `revokedAt` у совпавшего разрешения). Тот же `id` с другими полями — другое разрешение; отозванная запись, отсутствующая в файле, удаляется; конфликт отзывов не является ошибкой файла; `ImportResult` отдаёт готовые тексты поправок, `App.tsx` не меняется. Ни одна задача пока не выполнена.

## 0. Подготовка и фиксация дефекта

- [ ] 0.1 Перенести только тест `src/components/import-revocation.test.tsx` из коммита `fcd3cabc8e6c7812155d200096349d81ce07390c` (не переносить ветку, не менять ожидания) (AC01–AC04, AC10).
- [ ] 0.2 До изменения продуктового кода запустить `npx vitest run src/components/import-revocation.test.tsx`: тест должен упасть на проверке `access-result`/`explanation-item-<id>` после импорта, а не раньше. Зафиксировать ожидаемое падение в отчёте исполнителя (AC03, AC04, AC10).
- [ ] 0.3 Запустить `make test` на базе изменения и убедиться, что 258 существующих тестов проходят; это опорная точка для регрессии (AC14).

## 1. Чистое правило конфликтов в слое приложения

- [ ] 1.1 Первый цикл `src/app/import-conflicts.test.ts`: `resolveImportConflicts(current, incoming)` считает разрешения совпавшими по типу и идентификатору субъекта, `serviceId` и обеим границам после нормализации UTC; `id` не участвует. Red: модуля нет. Green: модуль и экспортируемая из `src/app/permissions.ts` функция `isSamePermission`. Проверить `npx vitest run src/app/import-conflicts.test.ts` (AC11).
- [ ] 1.2 Цикл: текущий `revokedAt = 2026-12-02T09:00:00.000Z`, в файле его нет → результат содержит именно этот момент. Запрещено чтение `Date.now()` и `new Date()` без аргумента: момент берётся только из записи текущей конфигурации. Проверяемые примеры: Анна, «Репозиторий», интервал [06:00, 15:00)Z; доступ в 08:00Z есть до отзыва, в 10:00Z закрыт (AC03, AC11).
- [ ] 1.3 Цикл: в текущей конфигурации отзыва нет, в файле тоже → результат равен файлу по содержимому, `corrections` пуст; доступ внутри интервала сохраняется (AC05).
- [ ] 1.4 Цикл: отзыв есть только в файле → берётся он; отзыв есть в обоих → сохраняется более ранний (`min`): 09:00Z против 10:00Z даёт 09:00Z в обе стороны; если в файле более ранний отзыв, итог равен файлу и поправки нет; неразбираемый `revokedAt` не доходит сюда, потому что парсер его отклоняет (AC11).
- [ ] 1.5 Цикл: разные `id` при одинаковых субъекте, сервисе и интервале → отзыв переносится на `id` файла; одинаковый `id` при других субъекте/сервисе/интервале → отзыв не переносится; постоянное и временное на одну пару не совпадают (AC11).
- [ ] 1.6 Цикл: пользователи, группы, сервисы, порядок и `id` разрешений берутся из файла; записи, отсутствующие в файле, удаляются вместе с отзывом; исходные конфигурации не мутируются (проверка через замороженные копии или повторное использование входов). Зафиксировать ограничения сценариями «Интервал изменился в файле», «Сервис изменился в файле» и «Смена типа временное ↔ постоянное» (AC11).
- [ ] 1.7 Цикл: групповое временное разрешение и файл версии 2 без `revokedAt` — отзыв сохраняется по тому же правилу; `corrections` называет разрешение файла (AC11).
- [ ] 1.8 Цикл: несколько текущих совпадений с разными `revokedAt` → берётся самый ранний; несколько одинаковых записей в файле → отзыв применяется к каждой, дубли не удаляются, поправок столько же, сколько записей (AC11).
- [ ] 1.9 Refactor: `addPermission` в `src/app/permissions.ts` переиспользует `isSamePermission`; регрессия `src/app/permissions.test.ts` зелёная, правило дубликатов не изменилось. Запустить `npx vitest run src/app/permissions.test.ts src/app/import-conflicts.test.ts`.

## 2. Слой приложения: импорт, тексты поправок и результат

- [ ] 2.1 Цикл `src/app/index.test.tsx`: `importJson` при ошибке разбора возвращает `{ ok: false, errors }`, конфигурация хука и `localStorage` не меняются, `resolveImportConflicts` не применяется. Проверить файл с несуществующим сервисом и файл версии 3 с `revokedAt` у постоянного разрешения. Конфликт отзывов ошибкой не считается: файл без `revokedAt` при текущем отзыве даёт `ok: true` и поправку, а не `import-error` (AC06).
- [ ] 2.2 Цикл хука: успешный импорт без конфликтов заменяет конфигурацию, сохраняет её один раз и возвращает `{ ok: true }` без `corrections`; проверяется в `src/app/index.test.tsx` (AC05).
- [ ] 2.3 Цикл компонента: тот же импорт без конфликтов показывает `import-status` «Конфигурация заменена» и не показывает `import-corrections`; проверяется в `src/components/App.test.tsx`; часы не читаются, момент расчёта задаётся явно (AC05, AC07).
- [ ] 2.4 Цикл хука: успешный импорт с конфликтом возвращает `{ ok: true, corrections: [...] }`, где `ImportCorrection` — `{ permissionId, text }`; текст собран в слое приложения с именем получателя, названием сервиса и `formatRevokedTerm(permission, timeZone)`. Конфигурация и `localStorage` содержат скорректированный результат. Запрещено чтение часов. Отдельно проверить файл с более ранним `revokedAt`, чем в текущей конфигурации: применяется более ранний момент, `corrections` пуст (AC03, AC07, AC11).
- [ ] 2.5 Цикл: повторный импорт того же файла даёт ту же конфигурацию и тот же список поправок; более поздний `revokedAt` не заменяет сохранённый (AC11).
- [ ] 2.6 Цикл: при исключении `localStorage.setItem` импорт возвращает `ok: true`, состояние вкладки обновлено, ошибка не проброшена, сохранённая копия может остаться прежней — базовое правило `saveConfig` (AC11).
- [ ] 2.7 Граница типов и архитектуры: `ImportCorrection` и `ImportResult.corrections?` объявлены в `src/app/index.ts`; `ConfigTransfer` рендерит только `correction.text`, его пропсы не меняются; `src/components/App.tsx` не меняется; компоненты импортируют только из `../app` и не импортируют `src/domain` (`docs/architecture.md`).

## 3. Наблюдаемое поведение интерфейса

- [ ] 3.1 Цикл `src/components/App.test.tsx`: после импорта без поправок `import-status` показывает «Конфигурация заменена», `import-corrections` отсутствует (AC07, AC09).
- [ ] 3.2 Цикл: после импорта с поправкой есть `import-corrections` с заголовком «Отзывы сохранены при импорте» и `import-correction-<permissionId>` с точным текстом «Анна Белова: «Репозиторий», отзыв 02.12.2026, 12:00 UTC+03:00 (Europe/Moscow)». Тест точного текста AC07 выполняется в `src/components/App.test.tsx` с поясом Europe/Moscow; проверить также групповое разрешение («Группа «Поддержка»: «Почта», отзыв …»). Отдельно проверить файл с более ранним отзывом: блок `import-corrections` не показывается, потому что применены данные файла (AC07).
- [ ] 3.3 Цикл: после ошибки показан `import-error` с заголовком «Файл не принят, конфигурация осталась прежней», `import-corrections` и `import-status` отсутствуют, конфигурация и `localStorage` прежние; повторный успешный импорт убирает ошибку и старый блок поправок (AC06).
- [ ] 3.4 Цикл: исходный диагностический тест `src/components/import-revocation.test.tsx` проходит без изменения ожиданий; после импорта `access-result` показывает «Доступа нет», `access-sources` отсутствует (AC03, AC04, AC10).
- [ ] 3.5 Цикл: раздельно проверить два случая. (а) Других активных источников нет: `explanation-item-<id>` сохранённого отзыва имеет `data-status="revoked"`, активных строк нет, `access-result` — «Доступа нет», `access-sources` отсутствует. (б) Действует постоянное групповое разрешение на тот же сервис: `access-result` — «Доступ есть», `access-sources` называет группу, `explanation-item-<id>` отозванного — `revoked` (AC08).
- [ ] 3.6 Цикл: прежние `data-testid` (`import-input`, `import-status`, `import-error`, `export-link`, `access-result`, `access-sources`, `access-explanation`, `explanation-item-<id>`) не переименованы; новые `import-corrections` и `import-correction-<permissionId>` присутствуют только при поправках (AC09).
- [ ] 3.7 Интеграционный цикл версии 2 через `App`: при текущем совпадающем отзыве импортируется файл версии 2 без `revokedAt`; `import-status` «Конфигурация заменена», блок поправок показан, кнопки `permission-revoke-<id>` у записи нет, доступ после отзыва закрыт (AC11).
- [ ] 3.8 Регрессия `src/components/Permissions.test.tsx`: сценарии импорта версий 1/2, ошибок и статуса проходят; правок не ожидается, файл входит в границы на случай изменения `ConfigTransfer`.

## 4. Проверки и ручная приёмка

- [ ] 4.1 Запустить `make test` — все тесты, включая перенесённый диагностический и новые сценарии конфликтов, проходят (AC10, AC11, AC14).
- [ ] 4.2 Запустить `make lint`, `make lint-arch`, `make build`: в `src/domain` нет чтения часов, компоненты не импортируют `src/domain`, новых зависимостей и сетевых обращений нет (AC14).
- [ ] 4.3 Запустить `openspec validate import-revocation --strict` и `openspec validate --all --strict` — код выхода 0 (AC14).
- [ ] 4.4 Пройти ручную приёмку из `docs/tasks/import-revocation.md` (Анна Белова, «Репозиторий», 02.12.2026 09:00–18:00, отзыв 12:00, проверка 13:00): доступ после импорта закрыт без дополнительных действий, сообщение об импорте называет сохранённый отзыв; в конфигурации без отзыва тот же файл сохраняет доступ; некорректный файл не меняет конфигурацию и сохранённую копию. Расхождения исправить и отразить в тестах и спецификации (AC03–AC08).
- [ ] 4.5 Проверить, что `import-status` и `import-error` сохранили прежние тексты, а `permission-*` и `explanation-*` не затронуты (AC09).

## 5. Финализация и верификация — не задачи исполнителя

Пункты ниже исполнитель НЕ отмечает: их выполняет оркестратор на стадиях `finalize` и `verify`, решения по находкам принимает человек через гейты, доказательства фиксируются в state.

- AC12: дельта переносится в две базовые спецификации — `openspec/specs/config-import/spec.md` (ADDED и MODIFIED «Файл версии 2 с временными разрешениями без revokedAt принимается») и `openspec/specs/temporary-permissions/spec.md` (MODIFIED «Обратная совместимость импорта и экспорта версии 3»); `node scripts/sdlc-verify-base-specs.mjs verify` подтверждает соответствие.
- AC13: изменение архивируется в `openspec/changes/archive/<date>-import-revocation/`; отчёты `docs/reviews/import-revocation/spec-attempt-<N>.md`, `code-attempt-<N>.md` и `final.md` сохранены, находки закрыты или приняты человеком.
- После финализации повторно запустить `openspec validate --all --strict` и все команды из `.sdlc/config.json` на HEAD финализационного коммита (AC14).

## Workflow follow-up

- Архивировать изменение только после реализации, ручной приёмки и ревью: `openspec archive import-revocation` (НЕ сейчас).
- Перед архивацией проверить: каждое требование дельт не длиннее 500 символов и имеет минимум один сценарий WHEN/THEN.
- Не менять `openspec/specs/**` до финализации и не коммитить в `main`.
