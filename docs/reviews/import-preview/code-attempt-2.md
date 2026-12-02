<!-- sdlc:findings
{
  "schemaVersion": 1,
  "reviewKind": "code",
  "attempt": 2,
  "verdict": "accept",
  "shaAtReview": "d711ca8df0160ad0aed47f2bc7c1ddc5724d007a",
  "findings": [],
  "closes": ["CODE-1"]
}
-->

## Verdict

`accept`: находка CODE-1 действительно устранена на `d711ca8df0160ad0aed47f2bc7c1ddc5724d007a`. Сводка сущностей теперь печатает только имена: добавленные и удалённые записи — по имени, изменённые — «было → стало» по именам, пользователь с изменением состава групп — «<имя> (состав групп)». Внутренние `id` в обычный текст сводки не попадают; на это есть автоматический тест с точным ожидаемым текстом. Новых блокирующих или существенных находок нет, регрессий в строках разрешений, расчёте доступа и остальных AC01–AC16 не обнаружено.

## Закрытие CODE-1

| Где | Что изменено | Статус |
| --- | --- | --- |
| `src/app/index.ts:268-286` (`entityCaption`) | Added/removed печатают имя из `afterName`/`beforeName`; changed с разными именами — `beforeName → afterName`; changed-пользователь с одинаковым именем и изменённым составом групп — `<имя> (состав групп)`. Внутренний `id` остаётся только аварийным запасным значением при отсутствии имени, что для валидной конфигурации недостижимо. | closed |
| `src/components/ConfigTransfer.test.tsx:185-212` | Новый тест проверяет точный текст сводки групп (`добавлено — Финансы; удалено — Поддержка; изменено — Разработка → Разработка 2`), точный текст сводки пользователей (`изменено — Борис Каримов (состав групп)`) и отсутствие внутренних идентификаторов `support|development|finance` в тексте. | closed |

Ранее CODE-1 описывал печать `<id> → <имя>` и `<имя> → <id>` для добавленных/удалённых записей. В текущем коде эти ветки выбирают только имя, поэтому удаление группы больше не выглядит как переименование во внутренний идентификатор.

## Findings

Нет. Новых находок не обнаружено: high — 0, medium — 0, low — 0.

## Evidence / limits

- Проверенный SHA: `d711ca8df0160ad0aed47f2bc7c1ddc5724d007a` (HEAD, не сдвинут). Диапазон исправления: `8ef865c8bc37b918b32cbb7d5dfbe1d3d88b05b9..d711ca8df0160ad0aed47f2bc7c1ddc5724d007a` — изменены только `src/app/index.ts` и `src/components/ConfigTransfer.test.tsx`. Полный продуктовый дифф: `ffd0c00f361612aaee2b1d5794db73ec0af53728..d711ca8df0160ad0aed47f2bc7c1ddc5724d007a` — 10 файлов, все входят в согласованные `boundary:include-path`.
- Прочитаны `docs/prompts/review-code.md`, `docs/tasks/import-preview.md`, `.opencode/sdlc/templates/review-report.md`, `openspec/changes/import-preview/{proposal,design,tasks}.md`, дельты `import-preview`, `config-import`, `temporary-permissions`, `docs/architecture.md`, `docs/security-requirements.md`, `AGENTS.md`, `docs/reviews/import-preview/code-attempt-1.md`, реализация `src/app/{import-preview,index,import-conflicts,permissions,config-file,storage,term,time,seed}.ts`, `src/domain/{access,model}.ts`, `src/components/{ConfigTransfer,App,PermissionsPanel}.tsx` и тесты.
- Проверки на HEAD: `make test` — 14 файлов, 345 тестов, все прошли; `make lint` — oxlint и oxfmt без ошибок; `make lint-arch` — ast-grep, код 0; `make build` — `tsc --noEmit` и `vite build` без ошибок; `openspec validate --all --strict` — 6/6; `node scripts/sdlc-planning-manifest.mjs verify` — `ok: true`, 6 артефактов, `aggregateSha256` совпадает с манифестом; `node scripts/sdlc-verify-base-specs.mjs verify` — `ok: true`, `capabilities: 0`.
- Архитектура и безопасность: дифф затрагивает только согласованные include-path; `src/domain/**`, `src/app/{config-file,storage,seed}.ts`, `src/app/import-conflicts.ts` и `src/components/PermissionsPanel.tsx` не изменены. Компоненты не импортируют `src/domain` и не читают `localStorage` в продуктовом коде; `localStorage` пишется только в `replace` при подтверждении и обычных действиях. В `src` нет `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`. Ошибка файла по-прежнему не меняет конфигурацию и хранилище; подтверждение делает одну замену и одно сохранение; правило сохранения отзыва по-прежнему принадлежит `resolveImportConflicts`, а `diffImport` только классифицирует его результат.
- Отсутствие регрессий: контрольный пример AC03 даёт ровно `added-p5`, `removed-p6`, `changed-p3`; порядок строк added/removed/changed/kept сохранён; `kept` берётся из `corrections` и подавляет только потреблённую пару; коллизия `id` даёт одновременно `kept-p9` и `changed-p9`; живый пересчёт, `currentChanged`, защита от старой ревизии и устаревшего асинхронного чтения, отмена без отката действий и reload без применения файла покрыты тестами. Существующие `data-testid` (`import-input`, `import-status`, `import-error`, `import-corrections`, `import-correction-<id>`, `export-link`, `access-*`, `permission-*`, `explanation-*`) сохранены.
- `git status` после ревью: продуктовые пути чисты, HEAD равен `d711ca8df0160ad0aed47f2bc7c1ddc5724d007a`; создан только этот отчёт (`docs/reviews/` остаётся untracked, как и до ревью).
- Остаточное ограничение, не являющееся находкой: при одновременном переименовании пользователя и смене состава его групп сводка показывает «было → стало» по именам и не добавляет отдельную пометку «состав групп». Нормативные сценарии Q1/дельты требуют показа изменённой записи по имени, а сценарий «Изменён состав групп пользователя» покрыт отдельно; нарушения требования нет.
