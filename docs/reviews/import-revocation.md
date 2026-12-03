# Итоговый отчёт ревью — import-revocation

## Попытки ревью

| Вид | Попытка | Verdict | Отчёт |
| --- | --- | --- | --- |
| spec | 1 | changes-required (8 находок) | [spec-attempt-1.md](import-revocation/spec-attempt-1.md) |
| spec | 2 | changes-required (1 новая находка, SPEC-1…SPEC-8 закрыты) | [spec-attempt-2.md](import-revocation/spec-attempt-2.md) |
| spec | 3 | accept, SPEC-9 закрыта | [spec-attempt-3.md](import-revocation/spec-attempt-3.md) |
| code | 1 | accept, находок нет | [code-attempt-1.md](import-revocation/code-attempt-1.md) |

## Находки и решения человека

Все решения записаны человеком через `sdlc findings decide` (scope `findings-decision`); waiver не применялись.

| № | Серьёзность | Где | Находка | Решение | fixSha | Статус |
| --- | --- | --- | --- | --- | --- | --- |
| SPEC-1 | high | `openspec/changes/import-revocation/specs/config-import/spec.md` | Дельта ADDED оставляет противоречие с базовыми требованиями импорта версии 2 | fixed: MODIFIED-дельты `config-import` и `temporary-permissions` с предусловием | `619ef247c303c70738dc40fc238fa40afdb81c50` | closed (spec:2) |
| SPEC-2 | high | `openspec/changes/import-revocation/specs/config-import/spec.md` | Закрытие доступа после импорта игнорирует другие источники | fixed: условие «при отсутствии других активных источников» и сценарий с группой | `619ef247c303c70738dc40fc238fa40afdb81c50` | closed (spec:2) |
| SPEC-3 | medium | `openspec/changes/import-revocation/design.md` | Видимость поправки при более раннем отзыве из файла противоречива | fixed: поправка только при отличии от значения файла; сценарий без блока | `619ef247c303c70738dc40fc238fa40afdb81c50` | closed (spec:2) |
| SPEC-4 | medium | `openspec/changes/import-revocation/design.md` | Контракт `corrections` не даёт имён для текста поправки | fixed: `ImportCorrection = { permissionId, text }`, текст собирается в слое приложения | `619ef247c303c70738dc40fc238fa40afdb81c50` | closed (spec:2) |
| SPEC-5 | medium | `openspec/changes/import-revocation/tasks.md` | `ConfigTransfer` не получает `timeZone`; `App.tsx` вне Impact/границ | fixed: текст форматируется в слое приложения, `App.tsx` не меняется, `Permissions.test.tsx` в границах | `619ef247c303c70738dc40fc238fa40afdb81c50` | closed (spec:2) |
| SPEC-6 | medium | `openspec/changes/import-revocation/specs/config-import/spec.md` | «Текущий момент» допускает чтение часов | fixed: «момент `revokedAt` из текущей конфигурации»; часы запрещены | `619ef247c303c70738dc40fc238fa40afdb81c50` | closed (spec:2) |
| SPEC-7 | low | `openspec/changes/import-revocation/design.md` | Поведение при нескольких совпавших записях не нормативно | fixed: правило дублей в дельте и тест | `619ef247c303c70738dc40fc238fa40afdb81c50` | closed (spec:2) |
| SPEC-8 | low | `openspec/changes/import-revocation/specs/config-import/spec.md` | Абсолютное требование к `localStorage` не учитывает недоступное хранилище | fixed: оговорка «при доступном хранилище» и сценарий с `Storage` | `619ef247c303c70738dc40fc238fa40afdb81c50` | closed (spec:2) |
| SPEC-9 | medium | `openspec/changes/import-revocation/specs/temporary-permissions/spec.md` | MODIFIED-дельты и сценарии закрывают доступ без оговорки о других источниках | fixed: оговорка во всех утверждениях, данные сценариев версии 2, групповой источник в файле | `6e1b283` | closed (spec:3) |

## Итог по серьёзностям

| Серьёзность | Найдено | Fixed | Rejected | Accepted-risk | Открыто |
| --- | --- | --- | --- | --- | --- |
| high | 2 | 2 | 0 | 0 | 0 |
| medium | 5 | 5 | 0 | 0 | 0 |
| low | 2 | 2 | 0 | 0 | 0 |
| **Всего** | **9** | **9** | **0** | **0** | **0** |

Все находки закрыты последующими независимыми ревью: SPEC-1…SPEC-8 — попыткой 2, SPEC-9 — попыткой 3. Открытых находок нет; code-ревью попытки 1 завершилось `accept` без находок. Решения по всем находкам приняты человеком; отказов и принятых рисков нет.
