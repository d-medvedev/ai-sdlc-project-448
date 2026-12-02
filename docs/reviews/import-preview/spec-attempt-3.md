<!-- sdlc:findings
{
  "schemaVersion": 1,
  "reviewKind": "spec",
  "attempt": 3,
  "verdict": "accept",
  "shaAtReview": "ffd0c00f361612aaee2b1d5794db73ec0af53728",
  "findings": [],
  "closes": ["SPEC-5", "SPEC-6"]
}
-->

## Verdict

`accept`: обе находки предыдущей попытки (SPEC-5 и SPEC-6) действительно устранены на `ffd0c00f361612aaee2b1d5794db73ec0af53728`, новых блокирующих или существенных проблем не найдено.

Правило `kept` теперь подавляет только пару «target — потреблённая текущая запись», поэтому при коллизии `id` одновременно показываются `kept-p9` и `changed-p9`; это одинаково записано в proposal.md:13, design.md:77,100-102,260,280, в дельте import-preview (spec.md:78,100-103,140) и в задачах 1.10, 3.2, 5.7 с отдельным `boundary:dataset`. Устаревшее подтверждение больше не требует недостижимого «изменения без обновления ревизии»: задача 2.6 сохраняет `preview.revision`, меняет конфигурацию штатным действием и вызывает `confirmImport` со старой ревизией; design.md:55,208 и spec.md:40,47-50 явно называют `stale` защитной гарантией слоя при живом пересчёте. Монотонная `configRevision` (design.md:210) не нарушена.

AC01–AC16 покрыты дельтой, сценариями и задачами; формат версии 3, ключ `access-policy-simulator:config`, доменный расчёт, существующие `data-testid`, архитектурные границы и четыре ограничения СБ сохранены. `openspec validate --all --strict` проходит (6 passed). Шесть хешей планирующих артефактов совпадают с `docs/planning/import-preview/approval-manifest.json`; все семь `boundary:check-command` дословно совпадают с `checks` из `.sdlc/config.json`.

### Проверка закрытия SPEC-5

- **Правило.** `kept` подавляет только потреблённую текущую запись и не является глобальным запретом на `changed` для того же `id` (spec.md:78,140; design.md:77,102). Остальные current классифицируются по `id`; потреблённая current не removed, target не added/changed относительно неё.
- **Проверяемый сценарий.** «kept и changed при коллизии id» (spec.md:100-103): текущие p7 Анна/Репозиторий с отзывом и p9 Борис/Почта, файл p9 Анна/Репозиторий без `revokedAt` → одновременно `kept-p9` и `changed-p9`, без `removed-p7` и `added-p9`. Пример продублирован в design.md:280 и в `boundary:dataset` (design.md:325, tasks.md:40).
- **Автоматические тесты.** Юнит-цикл 1.10 (tasks.md:63) и компонентный цикл 3.2 (tasks.md:83); ручная приёмка 5.7 (tasks.md:110).
- **Согласованность.** proposal.md:13 и трассировка AC04 (proposal.md:45); design.md:77,85,100-102,260,280; tasks.md:57,63,83,110; дельта import-preview spec.md:78,100-103,140. Задача 1.4 корректно ограничена случаем «другой текущей p9 нет» (tasks.md:57).
- **AC03–AC04.** Контрольный пример AC03 (spec.md:80-83) и сценарии AC04 (spec.md:95-98,142-155) не изменены по смыслу; `changed-p9` в коллизии относится к отдельной текущей записи Борис/Почта, а не к потреблённой, что и зафиксировано в design.md:77,102. Исчезновение текущей p9 не скрывается.

### Проверка закрытия SPEC-6

- **Задача.** 2.6 (tasks.md:72) требует сохранить `preview.revision` до изменения, изменить конфигурацию выдачей/удалением/отзывом, вызвать `confirmImport` со старой ревизией и проверить `stale` без изменения `config`/`localStorage`, затем повторить подтверждение с актуальной ревизией.
- **API и поведение.** design.md:205-210: ревизия захватывается в `beginImportSelection`, `confirmImport(expectedRevision)` при несовпадении не вызывает `replace`, `configRevision` растёт в `replace` при каждом штатном изменении. Обход ревизии не требуется и не предполагается.
- **Сценарий и пример.** spec.md:40,47-50 и design.md:55,63,262,285; proposal.md:53 (AC12). Живой пересчёт (spec.md:159-179, design.md:53,207) и защитная роль `stale` описаны явно.
- **Достижимость теста.** Ветка `stale` вызывается публичной операцией слоя с сохранённой строкой ревизии; UI при живом пересчёте передаёт актуальную ревизию, поэтому ветка остаётся защитной гарантией, а не обязательным пользовательским шагом.

### Полнота AC01–AC16 и границы

- AC01–AC13 закреплены сценариями дельты и задачами 0.2–0.4, 1.1–1.10, 2.1–2.12, 3.1–3.10, 4.1–4.6; AC14–AC16 — разделом «Workflow follow-up» и задачами 5.1–5.8. В архиве пять завершённых изменений с proposal/design/tasks; в `docs/reviews` уже есть пять отчётов с колонками «№» и «Решение».
- Границы тестирования на этой стадии только предложены и не считаются согласованными: include/exclude, dataset для AC03/AC04/коллизии `id` и env присутствуют, семь `boundary:check-command` совпадают с `checks` дословно.

## Findings

Новых находок нет. Machine-readable блок содержит пустой `findings`; закрываются только SPEC-5 и SPEC-6 по зафиксированным решениям человека.

## Evidence / limits

- Проверен SHA `ffd0c00f361612aaee2b1d5794db73ec0af53728` (HEAD, ветка `change/import-preview`). `git status --short` показывает только неотслеживаемый каталог `docs/reviews/import-preview/`; продуктовый код и планирующие артефакты не менялись, единственный созданный файл — этот отчёт.
- Диапазон изменений с предыдущей попытки: `git diff 84f8faccbd2bdd6428342fea263eb41bfdd1885d..HEAD -- openspec/changes/import-preview` — 5 файлов (proposal, design, tasks, дельта import-preview, манифест); дельты config-import и temporary-permissions не менялись.
- Прочитаны `docs/prompts/review-spec.md`, `docs/tasks/import-preview.md`, `docs/sdlc-integration.md`, `.opencode/sdlc/templates/review-report.md`, артефакты изменения и три дельты, базовые спеки `config-import`, `temporary-permissions`, `access-calculation`, `access-explanation`, `group-filter`, `docs/architecture.md`, `docs/security-requirements.md`, `docs/retro/2026-12-02-spec-compatibility.md`, отчёты `spec-attempt-1.md` и `spec-attempt-2.md`, а также `src/app/{index,import-conflicts,permissions,seed,config-file,storage}.ts`, `src/domain/access.ts`, `src/components/{App,ConfigTransfer,PermissionsPanel}.tsx`, список тестов и `Makefile`.
- `openspec validate --all --strict` — код 0 (6 passed). Пересчитанные sha256 всех шести артефактов совпадают с `docs/planning/import-preview/approval-manifest.json`.
- `node scripts/sdlc-planning-manifest.mjs verify` возвращает код 1 с `state.taskSnapshot.specRef is not set; approval manifest is missing` — ожидаемое состояние до гейта `approval` (state в этом worktree ещё не содержит `specRef`/`testBoundaries`), а не расхождение артефактов.
- `make test` в рамках spec-ревью не запускался: реализация не начата, продуктовый код не менялся. Проверка семантических противоречий выполнена чтением, поскольку `openspec validate` их не обнаруживает.
- Остаточное ограничение формулировок: design.md:102 описывает остальные current сокращённо («при совпадении `id` с target — changed»), тогда как нормативное условие «changed только при отличии содержимого» задано в spec.md:78 и design.md:74-75,113. Реализации и тестам следует опираться на эти нормы; отдельной находкой это не считается, так как нормативная дельта однозначна и пустой предпросмотр идентичного файла закреплён AC05.
