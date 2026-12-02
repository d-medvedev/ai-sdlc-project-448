# Tasks

Реализация **не начата**: все задачи ниже не выполнены. Порядок TDD: Red (падающий тест на одно поведение) → Green (минимальная реализация) → Refactor. Первыми пишутся тесты на отсутствие изменений данных до подтверждения.

Границы тестирования (согласуются на гейте `approval`, здесь — предложение):

```text
boundary:check-command:make test
boundary:check-command:make lint
boundary:check-command:make lint-arch
boundary:check-command:make build
boundary:check-command:openspec validate --all --strict
boundary:check-command:node scripts/sdlc-planning-manifest.mjs verify
boundary:check-command:node scripts/sdlc-verify-base-specs.mjs verify

boundary:include-path:src/app/import-preview.ts
boundary:include-path:src/app/import-preview.test.ts
boundary:include-path:src/app/import-conflicts.ts
boundary:include-path:src/app/import-conflicts.test.ts
boundary:include-path:src/app/index.ts
boundary:include-path:src/app/index.test.tsx
boundary:include-path:src/components/ConfigTransfer.tsx
boundary:include-path:src/components/ConfigTransfer.test.tsx
boundary:include-path:src/components/App.tsx
boundary:include-path:src/components/App.test.tsx
boundary:include-path:src/components/Permissions.test.tsx
boundary:include-path:src/components/import-revocation.test.tsx

boundary:exclude-path:src/domain/access.ts
boundary:exclude-path:src/domain/model.ts
boundary:exclude-path:src/app/config-file.ts
boundary:exclude-path:src/app/storage.ts
boundary:exclude-path:src/app/seed.ts
boundary:exclude-path:src/components/PermissionsPanel.tsx

boundary:dataset:seedConfig p1–p5; экспорт исходной конфигурации; выдать p6; удалить p5; в файле у p3 изменён сервис; ожидаются ровно import-preview-added-p5, import-preview-removed-p6, import-preview-changed-p3; после подтверждения конфигурация равна файлу

boundary:dataset:текущее p6 Анна/Репозиторий [2026-12-02T06:00:00.000Z, 2026-12-02T15:00:00.000Z) с revokedAt 2026-12-02T09:00:00.000Z; файл-снимок без revokedAt; ожидается import-preview-kept-p6 без removed/changed; после подтверждения import-corrections показывает p6, доступ в 2026-12-02T10:00:00.000Z закрыт при отсутствии других активных источников

boundary:dataset:текущие p7 Анна/Репозиторий с revokedAt и p9 Борис/Почта; файл p9 Анна/Репозиторий без revokedAt; ожидаются одновременно import-preview-kept-p9 и import-preview-changed-p9, без import-preview-removed-p7 и import-preview-added-p9

boundary:env:новый модуль diff не читает часы; тесты компонентов фиксируют Europe/Moscow и задают evaluation-time явно; useSimulator может инициализировать evaluation-time текущим временем; localStorage сравнивается по ключу access-policy-simulator:config; ожидающий файл не сохраняется в localStorage
```

## 0. Базовая точка и первые Red-тесты

- [ ] 0.1 Запустить `make test` на базе изменения и зафиксировать, что существующие тесты проходят; это опорная точка для регрессии (AC16).
- [ ] 0.2 Добавить падающий тест `src/components/ConfigTransfer.test.tsx`: выбор корректного файла показывает `import-preview`, `import-confirm`, `import-cancel`, но не `import-status`; `access-result`, `export-link` и `localStorage` равны состоянию до выбора, пока пользователь не меняет `evaluation-time` и не выполняет действий (AC01, AC06).
- [ ] 0.3 Добавить падающий тест слоя приложения: подготовка импорта не вызывает `saveConfig` и не меняет `config`; только подтверждение меняет состояние и сохраняет один раз; отмена не меняет ни состояние, ни `localStorage` (AC06, AC09).
- [ ] 0.4 Убедиться, что тесты 0.2–0.3 падают на отсутствии предпросмотра, а не на несвязанной ошибке; зафиксировать падение в отчёте исполнителя (AC01, AC06).

## 1. Чистый модуль различий

- [ ] 1.1 Создать `src/app/import-preview.ts` и `src/app/import-preview.test.ts`; первый цикл: разрешение только в target — `added`, только в current — `removed`, одинаковый `id` с другим содержимым — `changed`, одинаковый `id` и содержимое — без строки. Проверить `npx vitest run src/app/import-preview.test.ts` (AC02).
- [ ] 1.2 Добавить контрольный пример AC03: seed p1–p5, выдать p6, удалить p5, в файле изменить сервис p3; diff даёт ровно `added-p5`, `removed-p6`, `changed-p3`. Проверить, что `changed-p3` не дублируется как added/removed (AC03).
- [ ] 1.3 Добавить сценарий AC04: текущее p6 с `revokedAt`, файл без `revokedAt`; `kept` берётся из `corrections`, `changed`/`removed` для p6 подавляются; после применения набора corrections текст соответствует будущим `import-correction-<id>` (AC04).
- [ ] 1.4 Добавить сценарии разных `id`: p7/p9 без сохранённого отзыва дают `removed-p7` + `added-p9`; p7 с отзывом и p9 без дают только `kept-p9`, если другой текущей p9 нет; коллизия `id` проверяется в 1.10. Проверить явное разделение идентичности записи по `id` и семантической идентичности (Q5, AC04).
- [ ] 1.5 Добавить сценарии отзывов из файла: отзыв только в файле даёт `changed`, более ранний отзыв файла даёт `changed`, а не `kept`; отсутствие отзывов не создаёт `kept`. Проверить, что `revokedAt` сравнивается как содержимое (AC03, AC04).
- [ ] 1.6 Добавить сводку сущностей: переименование сервиса, смена `groupIds` пользователя, добавление/удаление группы; сводка называет записи по именам, построчных `testid` сущностей нет; `empty` не показывается при изменениях сущностей (AC03, Q1-B).
- [ ] 1.7 Добавить `empty`: полностью совпадающий файл даёт `import-preview-empty`; файл с отличиями только в сущностях — не даёт; файл с `kept` — не даёт (AC05).
- [ ] 1.8 Добавить детерминированное правило дублей: несколько текущих совпадений и несколько одинаковых записей файла; kept потребляет по одному текущему совпадению, лишние current показываются removed, лишние file — kept/added по правилу design; дедупликация не выполняется. Проверить повторяемость при разном порядке входов (design, Q4).
- [ ] 1.9 Refactor: вынести общие функции сравнения содержимого и сущностей, не дублировать `isSamePermission`; проверить, что `import-preview.ts` не читает часы и не импортирует браузерные API (AC16).
- [ ] 1.10 Коллизия `id`: текущие p7 Анна/Репозиторий с отзывом и p9 Борис/Почта; файл p9 Анна/Репозиторий без `revokedAt`; ожидаются одновременно `import-preview-kept-p9` и `import-preview-changed-p9`, без `removed-p7` и `added-p9`. Проверить, что kept подавляет только потреблённую пару, а `changed` показывает замену Бориса (AC03–AC04, SPEC-5).

## 2. Состояние ожидающего импорта в слое приложения

- [ ] 2.1 Цикл `src/app/index.test.tsx`: `beginImportSelection` возвращает `{ generation, revision }`; `prepareImport(selection, text)` с ошибочным файлом переводит состояние в `error`, не меняет `config` и `localStorage` (AC10).
- [ ] 2.2 Цикл: `prepareImport(selection, text)` с корректным файлом сохраняет ожидающий файл и отдаёт предпросмотр, но не вызывает `replace`/`saveConfig`; `access-result` и экспорт остаются прежними, пока пользователь не меняет `evaluation-time` и не выполняет действий (AC01, AC06).
- [ ] 2.3 Цикл: `confirmImport` применяет актуальный результат, вызывает `saveConfig` ровно один раз, очищает ожидающий файл, возвращает corrections; `import-status` и `access-result` отражают импорт (AC08).
- [ ] 2.4 Цикл: `cancelImport` очищает ожидающий файл, не меняет `config`/`localStorage`, не откатывает ранее выданное или отозванное разрешение; `evaluation-time` сохраняется (AC09, Q3).
- [ ] 2.5 Цикл: выдача, удаление и отзыв при открытом предпросмотре пересчитывают строки и выставляют `currentChanged`; уведомление `import-preview-current-changed` показывается; подтверждение применяет результат после пересчёта. Отдельно проверить отзыв временного p3: появляется `import-preview-kept-p3` и уведомление (Q3, AC12).
- [ ] 2.6 Цикл: устаревшее подтверждение. Сохранить `preview.revision` до изменения; изменить конфигурацию обычным действием (выдача, удаление или отзыв); вызвать `confirmImport` со старой ревизией. Результат `stale`, `config` и `localStorage` не меняются; экран при живом пересчёте показывает актуальные строки, а повторное подтверждение с актуальной ревизией применяет актуальный результат (Q3, SPEC-6, AC12).
- [ ] 2.7 Цикл: поколение выбора. `beginImportSelection` возвращает `{ generation, revision }`; `prepareImport` игнорирует результат старого поколения; `cancelImport` увеличивает поколение и не воскрешает старое чтение (Q2, AC12).
- [ ] 2.8 Цикл: ошибка `localStorage.setItem` при подтверждении не отменяет импорт, не пробрасывает исключение; состояние вкладки обновлено, сохранённая копия может остаться прежней (AC08, AC16).
- [ ] 2.9 Цикл: повторное подтверждение того же файла даёт ту же конфигурацию и corrections; более поздний `revokedAt` не заменяет сохранённый (AC11).
- [ ] 2.10 Цикл: снимок ревизии захватывается в `beginImportSelection`, а не в `prepareImport`. Начать чтение A, изменить конфигурацию до завершения `file.text()`, завершить чтение; `currentChanged === true`, уведомление показано, подтверждение применяет пересчитанный результат (Q3, SPEC-4).
- [ ] 2.11 Цикл: единый `ImportState` (`idle`/`error`/`preview`/`confirmed`) в слое приложения; `ConfigTransfer` не дублирует `preview`/`errors`/`confirmed`/`corrections`, а рендерит состояние из `../app`. Проверить очистку при новом выборе, ошибке, подтверждении и отмене (design, SPEC-4).
- [ ] 2.12 Цикл: смена `evaluation-time` при открытом предпросмотре пересчитывает `access-result` по обычному правилу, не меняет экспорт/`localStorage` и не применяет файл; отдельно проверить выдачу при открытом предпросмотре (SPEC-1, AC06).

## 3. Интерфейс предпросмотра

- [ ] 3.1 Цикл `src/components/ConfigTransfer.test.tsx`: выбор корректного файла показывает `import-preview` с `import-confirm` и `import-cancel`; `import-status` скрыт (AC01).
- [ ] 3.2 Цикл: строки `import-preview-added-<id>`, `removed-<id>`, `changed-<id>`, `kept-<id>` отображаются с готовыми текстами; порядок строк стабилен (added, removed, changed, kept); при коллизии `id` одновременно видны `kept-p9` и `changed-p9` (AC02–AC04, SPEC-5).
- [ ] 3.3 Цикл: `import-preview-empty` показывается для идентичного файла и отсутствует при изменениях сущностей или `kept`; `import-confirm` доступна (AC05).
- [ ] 3.4 Цикл: сводки `import-preview-users`, `import-preview-groups`, `import-preview-services` показываются только при изменениях, называют имена и не содержат построчных `testid` сущностей (Q1-B, AC03).
- [ ] 3.5 Цикл: выбор второго корректного файла заменяет предпросмотр; во время чтения нового файла старый предпросмотр скрыт и `import-confirm` недоступна; выбор ошибочного файла очищает предпросмотр и показывает `import-error`; следующий корректный файл убирает ошибку (Q2, AC10, AC12).
- [ ] 3.6 Цикл: медленное чтение A не перезаписывает быстрый выбор B; после выбора B показывается только B, A не применяется (Q2, AC12).
- [ ] 3.7 Цикл: `import-cancel` скрывает предпросмотр и статус, не меняет `access-result`, экспорт и `localStorage`; выдача, сделанная при открытом предпросмотре, остаётся (AC09, Q3).
- [ ] 3.8 Цикл: `import-confirm` скрывает предпросмотр, показывает `import-status`, `access-result` отражает импорт; при наличии corrections показывается `import-corrections` (AC08).
- [ ] 3.9 Цикл: существующие `data-testid` (`import-input`, `import-status`, `import-error`, `import-corrections`, `export-link`, `access-*`, `permission-*`, `explanation-*`) не переименованы; новые идентификаторы предпросмотра присутствуют, когда элементы отображаются (AC13).
- [ ] 3.10 Цикл `src/components/App.test.tsx`: автоматическая проверка reload. Выбрать файл и открыть предпросмотр, размонтировать и отрендерить `App` заново; `import-preview` отсутствует, ожидающий файл не применён, `localStorage` и `export-link` равны состоянию до выбора; после повторного выбора того же сотрудника/сервиса и установки того же `evaluation-time` `access-result` равен состоянию до выбора; при выдаче до reload выдача сохранена (AC07, SPEC-3).

## 4. Регрессия и совместимость

- [ ] 4.1 Адаптировать `src/components/Permissions.test.tsx`: тесты импорта версий 1, 2, 3 и ошибок добавляют подтверждение, но сохраняют все прежние проверки конфигурации, статуса, кнопок отзыва и `localStorage` (AC11, AC13, AC16).
- [ ] 4.2 Адаптировать `src/components/App.test.tsx` и `src/app/index.test.tsx`: `upload`/`importJson` больше не считаются применением без подтверждения; прежние проверки не ослаблены (AC08, AC16).
- [ ] 4.3 Адаптировать `src/components/import-revocation.test.tsx`: после выбора снимка добавляется `import-confirm`; отзыв остаётся в силе, `import-preview-kept-<id>` был показан до подтверждения, `explanation-item-<id>` после подтверждения имеет `data-status="revoked"` (AC11).
- [ ] 4.4 Проверить версии 1 и 2: выбор файла показывает предпросмотр, подтверждение даёт `import-status`; при совпадающем текущем отзыве показывается `kept`, после подтверждения — `import-corrections`; `evaluation-time` не сбрасывается (AC11, Q3).
- [ ] 4.5 Проверить безопасность и архитектуру: предпросмотр сам не пишет в `localStorage`, нет сетевых обращений; diff находится в `src/app`, компоненты не импортируют `src/domain`; `make lint-arch` проходит (AC16, security 1–4).
- [ ] 4.6 Регрессия `src/app/import-conflicts.test.ts`: правило сохранения отзыва и дублей не изменилось; предпросмотр использует `resolveImportConflicts`, а не собственную реализацию (Q4, AC04).

## 5. Обязательные проверки и ручная приёмка

- [ ] 5.1 Запустить `make test` — все тесты, включая новые сценарии предпросмотра и регрессию импорта, проходят (AC16).
- [ ] 5.2 Запустить `make lint` — oxlint и oxfmt без ошибок (AC16).
- [ ] 5.3 Запустить `make lint-arch` — правила каталогов и импортов соблюдены (AC16).
- [ ] 5.4 Запустить `make build` — `tsc --noEmit` и `vite build` проходят (AC16).
- [ ] 5.5 Запустить `openspec validate import-preview --strict` и `openspec validate --all --strict` — код выхода 0 (AC16).
- [ ] 5.6 Запустить `node scripts/sdlc-planning-manifest.mjs verify` на планирующих артефактах; на финализации после переноса дельт запустить `node scripts/sdlc-verify-base-specs.mjs verify` и проверить соответствие базовых спек (AC16).
- [ ] 5.7 Пройти ручную приёмку из `docs/tasks/import-preview.md`: предпросмотр без изменений данных, подтверждение, отмена, ошибочный и второй файл, изменение конфигурации до подтверждения, reload с повторным выбором сотрудника/сервиса и установкой того же `evaluation-time`, идентичный файл, цепочка «выдача временного → экспорт → отзыв → выбор файла → kept → подтверждение», контрольный пример AC03 и коллизия id p7/p9 с `kept-p9` + `changed-p9` (AC01–AC12, SPEC-5).
- [ ] 5.8 Проверить, что `import-status` и `import-corrections` появляются только после подтверждения, `import-error` — без предпросмотра, а конфликт отзыва разделён на фазы «выбор без ошибки и с kept» и «подтверждение с сохранением отзыва»; расхождения исправить и закрепить тестом (AC08, AC10, SPEC-1, SPEC-3).

## Workflow follow-up

- Провести независимые spec- и code-ревью по действующим правилам SDLC; отчёты сохранить в `docs/reviews/import-preview/`.
- Архивировать изменение только после реализации, ручной приёмки и ревью; не архивировать в рамках планирования.
- После финализации перенести дельты в базовые спеки и повторно запустить обязательные проверки на HEAD финализационного коммита.
- Merge выполняет только человек; агент не выполняет merge.
