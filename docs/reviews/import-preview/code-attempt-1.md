<!-- sdlc:findings
{
  "schemaVersion": 1,
  "reviewKind": "code",
  "attempt": 1,
  "verdict": "accept",
  "shaAtReview": "8ef865c8bc37b918b32cbb7d5dfbe1d3d88b05b9",
  "findings": [
    {
      "id": "CODE-1",
      "severity": "low",
      "title": "Сводка добавленных и удалённых сущностей печатает внутренний id и стрелку как переименование",
      "path": "src/app/index.ts",
      "line": 269,
      "status": "open"
    }
  ],
  "closes": []
}
-->

## Verdict

`accept`: реализация на `8ef865c8bc37b918b32cbb7d5dfbe1d3d88b05b9` соответствует согласованным артефактам изменения, четырём ограничениям СБ, трём архитектурным правилам и AC01–AC16 в части, выполняемой на стадии реализации. Двухфазный импорт, отсутствие записи до подтверждения, сохранение отзыва/`kept`, коллизия `id`, живой пересчёт, защита от устаревшей ревизии и от устаревшего асинхронного чтения, отмена без отката действий и reload без применения файла реализованы и покрыты автоматическими тестами. Блокирующих и существенных находок нет; единственная находка `low` носит косметический характер и не влияет на расчёт доступа.

## Findings

| № | Серьёзность | Где | Что нарушено | Пункт требования | Решение |
|---|---|---|---|---|---|
| CODE-1 | low | `src/app/index.ts:268-276` (`entityCaption`) | Для добавленной сущности сводка печатает `<id> → <имя>`, для удалённой — `<имя> → <id>`. Из-за этого, например, удаление группы выглядит как её переименование во внутренний идентификатор. Тест на текст добавленных/удалённых сущностей в диффе отсутствует; проверяются только объекты `EntityChange`. | `import-preview`, требование «Сводка изменений пользователей, групп и сервисов»: сводка SHALL называть добавленные, удалённые и изменённые записи по именам; design «Тексты и порядок строк» | |

Итог по серьёзностям: high — 0, medium — 0, low — 1.

## Evidence / limits

- Проверенный SHA: `8ef865c8bc37b918b32cbb7d5dfbe1d3d88b05b9`; диапазон реализации: `ffd0c00f361612aaee2b1d5794db73ec0af53728..8ef865c8bc37b918b32cbb7d5dfbe1d3d88b05b9`. После ревью продуктовые пути не менялись, HEAD не сдвинут; создан только этот отчёт.
- Прочитаны `docs/prompts/review-code.md`, `docs/tasks/import-preview.md`, `.opencode/sdlc/templates/review-report.md`, `openspec/changes/import-preview/{proposal,design,tasks}.md`, три дельты (`import-preview`, `config-import`, `temporary-permissions`), базовые спеки, `docs/architecture.md`, `docs/security-requirements.md`, `AGENTS.md`, отчёты `spec-attempt-1..3.md`, реализация и тесты `src/app/{import-preview,index,import-conflicts,permissions,config-file,storage,term,time}.ts`, `src/domain/{access,model}.ts`, `src/components/{App,ConfigTransfer,PermissionsPanel}.tsx` и связанные тесты.
- Проверки на HEAD: `make test` — 14 файлов, 344 теста, все прошли; `make lint` — oxlint/oxfmt без ошибок; `make lint-arch` — код 0 (правила `rules/` пусты, границы проверены вручную); `make build` — `tsc --noEmit` и `vite build` без ошибок; `openspec validate --all --strict` — 6/6; `node scripts/sdlc-planning-manifest.mjs verify` — ok; `node scripts/sdlc-verify-base-specs.mjs verify` — ok.
- Архитектура и безопасность: дифф затрагивает только согласованные include-path; `src/domain/**`, `config-file.ts`, `storage.ts`, `seed.ts`, `PermissionsPanel.tsx` не изменены; в `src` нет `fetch`/`XMLHttpRequest`/`sendBeacon`/`WebSocket`; `localStorage` пишется только в `replace` при подтверждении и обычных действиях; компоненты не импортируют `src/domain` и не читают хранилище; формат версии 3 и ключ `access-policy-simulator:config` не менялись.
- Трассировка ключевых AC: AC01/AC06 — `ConfigTransfer.test.tsx` («AC01/AC06…»), `App.test.tsx` («AC06…»); AC03 — `App.test.tsx` (точный пример p5/p6/p3) и `import-preview.test.ts` (ровно три строки); AC04 — `import-preview.test.ts` (kept-p6) и `index.test.tsx`/`Permissions.test.tsx` (kept и поправка); AC05 — `ConfigTransfer.test.tsx`; AC07 — `App.test.tsx` (reload); AC08/AC09 — `ConfigTransfer.test.tsx`/`App.test.tsx`; AC10/AC12 — `ConfigTransfer.test.tsx` (второй файл, ошибка, устаревшее чтение) и `index.test.tsx` (поколение, ревизия); AC11 — `import-revocation.test.tsx`; AC13 — проверки прежних `data-testid`; AC14/AC15 — архив (5 изменений) и отчёты `docs/reviews`; AC16 — прогоны выше.
- Ручная приёмка и merge в этом ревью не выполнялись; по инструкции отсутствие свидетельства ручного прогона не является находкой. Остаточное ограничение: `CODE-1` касается только текста сводки сущностей, нормативный расчёт доступа и строки разрешений не затронуты.
