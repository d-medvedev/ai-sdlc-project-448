# Независимое ревью изменения `temporary-access`

- База сравнения: `main...HEAD`, вершина — `f09a17c feat(temporary-access): временные разрешения и момент расчёта`.
- Артефакты: `openspec/changes/temporary-access/proposal.md`, `design.md`, `tasks.md`, `specs/access-calculation/spec.md`, `specs/config-import/spec.md`, `specs/temporary-permissions/spec.md`.
- Требования: `docs/security-requirements.md`, `docs/architecture.md`, `docs/adr/0001-time-representation.md`.
- Прогоны на ревью: `make test` — 144/144 тестов пройдено; `make lint`, `make lint-arch`, `make build` — код выхода 0; `npx openspec validate --all --strict` — 4/4; `git diff --check` — без замечаний.
- Ручная приёмка человеком завершена по условию задания; отметка 4.3 в диффе не выставлена, что по инструкции ревью не является находкой.

## А. Соответствие реализации артефактам

Задачи 1.1–4.6 реализованы и прослеживаются в диффе; 4.3 — ручная приёмка по условию задания, 4.6 — этот отчёт:

- `src/domain/model.ts:9-17` — необязательные `validFrom`/`validUntil`; `src/domain/access.ts:23-38` — активность по полуоткрытому интервалу, постоянное разрешение только без обеих границ; `src/domain/access.ts:40-57` — фильтр активности до разделения на прямые и групповые источники.
- `src/app/time.ts:22-25,97-121` — форматирование `datetime-local` и разбор локального времени через `Intl` с кандидатами и отказами `nonexistent`/`ambiguous`; `src/app/time.ts:126-138` — части даты, времени и смещения UTC для срока.
- `src/app/term.ts:8-21` — текст срока с обеими границами, смещением каждой границы и именем пояса; постоянное или некорректное разрешение даёт `null`.
- `src/app/permissions.ts:8-27,42-70` — нормализация границ и правило дубликатов, включая различие постоянного и временного разрешений.
- `src/app/config-file.ts:19,93-164,207-235` — версия 2, канонический UTC, обе границы или ни одной, ветка версии 1 и отказ для полей интервала в версии 1.
- `src/app/index.ts:61-139` — состояние `evaluationTime`, разбор момента, выдача с интервалом и атомарный импорт; `src/components/App.tsx:36-45,88-105` и `src/components/PermissionsPanel.tsx:47-57,65-86,113-131` — наблюдаемое поведение экрана.
- `src/app/seed.ts`, `src/app/storage.ts`, `src/app/group-filter.ts` не менялись; новых зависимостей нет.

Поведения вне артефактов не обнаружено: новые экспорты и параметры (`timeZone`, `formatUtcInstant`, `PermissionInterval`, `AccessCheckResult`, `readUtcInstant`) описаны в `design.md`, а `seed.ts` остаётся постоянным, как требует `proposal.md`.

## Б. Четыре ограничения службы безопасности

1. **Конфигурация остаётся в браузере.** В `src` нет `fetch`, `XMLHttpRequest`, `navigator.sendBeacon` и `WebSocket`; `localStorage` используется только в слое приложения (`src/app/index.ts:62,69`). Дифф не добавляет сетевых обращений и зависимостей. Ограничение не нарушено.
2. **Импорт проверяется целиком до изменения данных.** `parseConfigFile` собирает все ошибки и возвращает `{ ok: false, errors }` до сборки результата (`src/app/config-file.ts:197-235`), а `importJson` вызывает `replace` только при `ok` (`src/app/index.ts:132-139`). Ошибка ссылки на несуществующего пользователя проверяется в `src/app/config-file.test.ts:134`; атомарность на уровне экрана и `localStorage` — на примере несуществующего сервиса в `src/components/Permissions.test.tsx:128`; неизменность сохранённой копии при ошибке интервала — в `src/app/config-file.test.ts:251`. Ограничение не нарушено.
3. **Операции затрагивают только выбранные разрешения.** `addPermission` добавляет ровно одну запись, `removePermission` фильтрует по идентификатору (`src/app/permissions.ts:42-76`). Тест `src/app/permissions.test.ts:99` подтверждает, что после удаления одной записи остальные разрешения сохраняются; `removePermission` копирует конфигурацию и меняет только `permissions` (`src/app/permissions.ts:73-76`), поэтому пользователи, группы и сервисы не затрагиваются. Ограничение не нарушено.
4. **Удаление или отзыв одного разрешения сохраняет независимые источники.** `calculateAccess` фильтрует по сервису и активности, затем отдельно собирает прямые и групповые источники (`src/domain/access.ts:43-55`). Тесты `src/app/permissions.test.ts:106` и `src/components/Permissions.test.tsx:89` подтверждают, что после удаления `p1` Анна сохраняет доступ к «Учёту» через группу «Бухгалтерия»; временное и постоянное разрешения на одну пару сосуществуют (`src/app/permissions.test.ts:20`, `src/components/App.test.tsx:467,479`). Ограничение не нарушено.

## В. Архитектурные правила

1. **Единый модуль расчёта.** Доступ считает только `src/domain/access.ts:40`; `src/components/App.tsx:36` берёт результат из `checkAccess` и не пересчитывает его. Новых расчётов в компонентах нет. Не нарушено.
2. **Момент расчёта передаётся явно.** В `src/domain/access.ts` нет `Date.now()` и `new Date()` без аргументов; момент приходит параметром `at`. Текущее время берёт слой приложения (`src/app/index.ts:63-64`), а `src/app/time.ts` и `src/app/term.ts` работают с переданными моментами. Не нарушено.
3. **Компоненты обращаются к конфигурации только через слой приложения.** `src/components/App.tsx:3-4` и `src/components/PermissionsPanel.tsx:3-4` импортируют значения и типы из `../app`; в `src/components` нет импортов `src/domain` и обращений к `localStorage`. Не нарушено.
4. **Граница типов.** Поля `validFrom`/`validUntil` объявлены в доменном `Permission` (`src/domain/model.ts:9-17`) и реэкспортированы из `src/app/index.ts:16`. Типы, нужные только слою приложения (`GrantResult`, `AccessCheckResult`, `PermissionInterval`), объявлены в `src/app` (`src/app/index.ts:18-23`, `src/app/permissions.ts:3`). Компоненты импортируют все типы из `../app`. Не нарушено.

## Г. Соответствие ADR `0001-time-representation.md`

- **Формат хранения.** Границы в модели — строки UTC (`src/domain/model.ts:13-16`); импорт принимает только `YYYY-MM-DDTHH:mm:ss[.sss]Z` и нормализует к `.sssZ` (`src/app/config-file.ts:93-115`); форма выдаёт `toISOString()` (`src/app/index.ts:110-111`); `addPermission` нормализует границы (`src/app/permissions.ts:8-21`). Все штатные пути сохранения дают миллисекунды и `Z`.
- **Версия и обратная совместимость.** `CONFIG_VERSION = 2` (`src/app/config-file.ts:19`); версии 1 и 2 принимаются, `version < 1` и `> 2` отклоняются разными сообщениями (`:207-219`); версия 1 без полей интервала даёт постоянные разрешения, а собственные ключи `validFrom`/`validUntil` в версии 1 приводят к отказу от файла целиком (`:132-143`). Тесты: `src/app/config-file.test.ts:92-113`, `src/components/Permissions.test.tsx:151`, `src/app/storage.test.ts:57`.
- **Чтение и показ времени.** Расчёт сравнивает абсолютные моменты (`src/domain/access.ts:31-37`); поля ввода содержат локальное настенное время и переводятся слоем приложения (`src/app/time.ts:97-121`, `src/components/App.tsx:88-94`); срок в панели показывается в поясе с именем IANA и смещением UTC у каждой границы (`src/app/term.ts:18-20`, `src/app/time.ts:126-138`).
- **Пропущенный и повторяющийся час.** `parseLocalDateTime` возвращает `nonexistent`/`ambiguous` и не угадывает момент (`src/app/time.ts:106-120`); сообщения выводятся в `src/app/index.ts:46-55,72-85`. Тесты: `src/app/time.test.ts:20,27`, `src/app/index.test.tsx:56,65`, `src/components/App.test.tsx:362`.
- **Границы интервала.** Используется `from <= at && at < until` (`src/domain/access.ts:37`); начало строго раньше окончания проверяется в форме (`src/app/index.ts:106`), импорте (`src/app/config-file.ts:159`) и домене (`src/domain/access.ts:23-38`). Тесты: `src/domain/access.test.ts:124,137,150,279`.
- **Один и тот же файл — один и тот же ответ.** Импорт отклоняет строки без зоны и со смещением, отличным от `Z` (`src/app/config-file.ts:103-113`), поэтому в расчёт попадают только канонические UTC-моменты; сравнение идёт по `Date.parse` абсолютных значений (`src/domain/access.ts:16-18`). Все штатные пути поступления границ нормализуют их к UTC.

## Д. Покрытие сценариев спецификации

### `access-calculation`

| Сценарий | Тест в диффе |
| --- | --- |
| Прямое разрешение даёт доступ | `src/domain/access.test.ts:52` |
| Групповое разрешение даёт доступ | `src/domain/access.test.ts:59` |
| Чужая группа не даёт доступ | `src/domain/access.test.ts:52` (точный список источников для `boris`/`ledger` не содержит `p2`) |
| Результат зависит от момента расчёта | `src/domain/access.test.ts:160,173`; экран — `src/components/App.test.tsx:231` |
| Результат не зависит от момента расчёта | `src/domain/access.test.ts:94` |
| Начало интервала включено | `src/domain/access.test.ts:124` |
| Окончание интервала не включено | `src/domain/access.test.ts:150` |
| Момент внутри интервала | `src/domain/access.test.ts:137` |
| Только начало интервала | `src/domain/access.test.ts:236` |
| Только окончание интервала | `src/domain/access.test.ts:250` |
| Неразбираемая граница | `src/domain/access.test.ts:264` |
| Начало не раньше окончания в модели | `src/domain/access.test.ts:279` |
| Постоянное разрешение в прошлом и будущем | `src/domain/access.test.ts:109` |
| До начала интервала остаётся постоянный источник | `src/domain/access.test.ts:160` |
| После окончания остаётся постоянный источник | `src/domain/access.test.ts:173` |
| Без постоянного источника доступа нет | `src/domain/access.test.ts:186` |
| Участник группы внутри интервала | `src/domain/access.test.ts:206` |
| Участник группы после окончания | `src/domain/access.test.ts:219` |

### `config-import`

| Сценарий | Тест в диффе |
| --- | --- |
| Экспорт пишет целочисленную версию | `src/app/config-file.test.ts:14,21` |
| Пустая конфигурация допустима | `src/app/config-file.test.ts:46` |
| Круговая проверка учебных данных | `src/app/config-file.test.ts:40` |
| Круговая проверка временного разрешения | `src/app/config-file.test.ts:25` |
| Лишние поля не мешают импорту | `src/app/config-file.test.ts:52` |
| Поля интервала в файле версии 1 | `src/app/config-file.test.ts:103` |
| Текст не является JSON | `src/app/config-file.test.ts:63` |
| Корень не объект | `src/app/config-file.test.ts:67` |
| Версия отсутствует или нецелая | `src/app/config-file.test.ts:74,80` |
| Версия новее поддерживаемой | `src/app/config-file.test.ts:86` |
| Версия меньше единицы | `src/app/config-file.test.ts:97` |
| Импорт файла прежнего формата | `src/components/Permissions.test.tsx:151` |
| Одиночная граница в версии 2 | `src/app/config-file.test.ts:203` |
| Обе границы пусты | `src/app/config-file.test.ts:92` (учебные данные без полей интервала), `:46` |
| Канонические значения приняты | `src/app/config-file.test.ts:181` |
| Строка без зоны отклонена | `src/app/config-file.test.ts:223` |
| Смещение вместо Z отклонено | `src/app/config-file.test.ts:229` |
| Несуществующая календарная дата отклонена | `src/app/config-file.test.ts:235` |
| Начало не раньше окончания в файле | `src/app/config-file.test.ts:241` |

### `temporary-permissions`

| Сценарий | Тест в диффе |
| --- | --- |
| По умолчанию стоит текущее время браузера | `src/components/App.test.tsx:222`, `src/app/index.test.tsx:11` |
| Значение поля имеет формат `datetime-local` | `src/components/App.test.tsx:222,245` |
| Изменение момента меняет ответ | `src/components/App.test.tsx:231` |
| Момент переживает смену выбора | `src/components/App.test.tsx:245` |
| Момент переживает успешный импорт | `src/components/App.test.tsx:258` |
| Момент очищен | `src/components/App.test.tsx:269` |
| Несуществующее местное время | `src/app/index.test.tsx:56` (текст ошибки в слое приложения), `src/components/App.test.tsx:269` (отрисовка ошибки и скрытие источников); отдельного экранного теста для DST-времени нет — находка №1 |
| Неоднозначное местное время | `src/app/index.test.tsx:65` (текст ошибки), `src/components/App.test.tsx:269` (отрисовка ошибки); отдельного экранного теста нет — находка №1 |
| Временное разрешение выдано | `src/components/App.test.tsx:296` |
| Пустые границы дают постоянное разрешение | `src/components/App.test.tsx:313`; отсутствие границ — `src/app/index.test.tsx:179`; доступ в 1990/2100 — `src/domain/access.test.ts:109` |
| Заполнено только начало | `src/components/App.test.tsx:324` |
| Равные границы | `src/components/App.test.tsx:324` |
| Начало позже окончания | `src/components/App.test.tsx:324` |
| Время в пропущенном часе | `src/components/App.test.tsx:362` |
| Время в повторяющемся часе | `src/components/App.test.tsx:362` |
| Временное разрешение рядом с постоянным | `src/components/App.test.tsx:406` |
| Повтор идентичного временного разрешения | `src/components/App.test.tsx:420` |
| Разные интервалы не дубликаты | `src/components/App.test.tsx:435` |
| Срок временного разрешения виден | `src/components/Permissions.test.tsx:40` |
| У постоянного разрешения срока нет | `src/components/Permissions.test.tsx:49` |
| Внутри интервала два источника | `src/components/App.test.tsx:467` |
| После окончания остаётся постоянный | `src/components/App.test.tsx:479` |
| После окончания без постоянного источника | `src/components/App.test.tsx:491` |
| До начала интервала без постоянного источника | `src/domain/access.test.ts:186`; отсутствие списка на экране — `src/components/App.test.tsx:491` |
| Постоянные идентификаторы доступны при открытии | `src/components/App.test.tsx:544` |
| Источники доступа сохраняют идентификатор | `src/components/App.test.tsx:563` |
| Сообщение формы сохраняет идентификатор | `src/components/App.test.tsx:563` |
| Статус импорта сохраняет идентификатор | `src/components/App.test.tsx:563` |

## Находки

| № | Серьёзность | Где | Что нарушено | Пункт требования | Решение |
| --- | --- | --- | --- | --- | --- |
| 1 | low | `src/components/App.test.tsx:221-279` | Нет экранного теста, который выставляет `evaluation-time` в пропущенный (`2026-03-29T02:30`) или повторяющийся (`2026-10-25T02:30`) час в `Europe/Berlin` и проверяет текст `access-result` и отсутствие `access-sources`. Проверены только `checkAccess` в `src/app/index.test.tsx:56,65` и отрисовка ошибки для пустого поля в `src/components/App.test.tsx:269`; поведение реализовано и покрыто по слоям, но не одним экранным сценарием. | `openspec/changes/temporary-access/specs/temporary-permissions/spec.md` — «Пустой или недопустимый момент», сценарий «Несуществующее местное время»; `docs/adr/0001-time-representation.md` — «Локальное время… отклоняются с сообщением» | Отклонено. Согласно design.md, раздел „Тестовые границы“, преобразование времени и сообщения об ошибках проверяются на уровне приложения, а отображение ошибки и скрытие источников — на уровне интерфейса. Существующее покрытие признано достаточным. Дополнительный сквозной тест не требуется. |

Находок уровня high и medium нет. Находка №1 (low) — отсутствие отдельного экранного теста для DST-ошибок `evaluation-time` — отклонена человеком: покрытие на уровне приложения и интерфейса признано достаточным, дополнительный сквозной тест не требуется.

## Итог

- high: 0
- medium: 0
- low: 1
- всего: 1
- отклонено: 1
- открытых: 0
