# Независимое ревью изменения `early-revoke`

- База сравнения: `main...HEAD`, вершина — `dc97799 feat(early-revoke): досрочный отзыв временных разрешений`.
- Модели: планирование и реализация — GigaChat 4; независимое ревью — DeepSeek V4.1 Flash (в реализации не участвовал).
- Артефакты: `openspec/changes/early-revoke/proposal.md`, `design.md`, `tasks.md`, `specs/access-calculation/spec.md`, `specs/config-import/spec.md`, `specs/temporary-permissions/spec.md`.
- Требования: `docs/security-requirements.md`, `docs/architecture.md`, `docs/adr/0001-time-representation.md`.
- Прогоны на ревью: `make test` — 202/202 теста в 10 файлах; `make lint`, `make lint-arch`, `make build` — код выхода 0; `npx openspec validate --all --strict` — 5/5; `git diff --check` — без замечаний.
- Ручная приёмка человеком завершена по условию задания; отметки 4.3 и 4.6 в `tasks.md` не выставлены, что по инструкции ревью не является находкой (4.6 закрывается этим отчётом).
- Предыдущего отчёта по `early-revoke` нет: это первое ревью, закрывать нечего.

## А. Соответствие реализации артефактам

Задачи 1.1–1.6, 2.1–2.6, 3.1–3.10, 4.1–4.2, 4.4–4.5 прослеживаются в диффе; 4.3 — ручная приёмка по условию задания, 4.6 — этот отчёт:

- `src/domain/model.ts:18` — необязательный `revokedAt` у `Permission`; `src/domain/access.ts:25-48` — единый предикат активности с отзывом, неразбираемым `revokedAt` и дефектом «постоянное с `revokedAt`»; фильтр по-прежнему до разделения на прямые и групповые источники (`:50-67`), порядок источников не изменился.
- `src/app/permissions.ts:82-93` — чистая `applyRevoke`: пишет только первый момент, при неизвестном идентификаторе возвращает ту же конфигурацию, другие записи не трогает; `addPermission` и `removePermission` не менялись.
- `src/app/index.ts:66-79,147-168` — `revokePermission` с порядком проверок «существование → временный характер → уже отозван → разбор момента», пустое поле берёт `evaluationTime`, успех заменяет конфигурацию и сохраняет её; `RevokeResult` объявлен рядом с `GrantResult` (`:19-27`).
- `src/app/config-file.ts:23,38-44,140-185` — `CONFIG_VERSION = 3`; версии 1–3; отказ `revokedAt` в версиях 1–2 и у постоянного в версии 3; канонический UTC через общий `readUtcInstant`; экспорт не пишет отсутствующее поле.
- `src/app/term.ts:23-35` — `formatRevokedTerm` из тех же частей `formatUtcInstant`, что и срок.
- `src/components/PermissionsPanel.tsx:45-46,65-73,90-119` — кнопка `permission-revoke-<id>` только у временного без отзыва, общее поле `permission-revoked-at`, термин `permission-revoked-term-<id>`, сообщения отзыва; `src/components/App.tsx:29,113` передаёт отдельное действие удаления.
- `src/app/seed.ts` не менялся; учебные конфигурации с отзывом строятся в тестах; новых зависимостей и сетевых обращений нет.

Поведение вне артефактов обнаружено одно: общий `invalidMoment` изменил сообщение для причины `format` не только у отзыва, но и у выдачи разрешения (`src/app/index.ts:55-63`). Это находка №1.

## Б. Четыре ограничения службы безопасности

1. **Конфигурация остаётся в браузере.** В `src` нет `fetch`, `XMLHttpRequest`, `navigator.sendBeacon` и `WebSocket`; `localStorage` читает и пишет только слой приложения (`src/app/index.ts:86,91-94`, `src/app/storage.ts:8-25`). Дифф не добавляет зависимостей и сетевых обращений. Ограничение не нарушено.
2. **Импорт проверяется целиком до изменения данных.** `parseConfigFile` собирает ошибки всех списков и возвращает `{ ok: false, errors }` до выдачи конфигурации (`src/app/config-file.ts:227-250`), а `importJson` вызывает `replace` только при `ok` (`src/app/index.ts:180-187`). Атомарность подтверждают `src/app/config-file.test.ts:134` (несуществующий пользователь), `:251` (ошибка интервала не меняет сохранённую копию), `src/components/Permissions.test.tsx:146` и `:225` (после ошибки `localStorage` прежний). Для нового случая «`revokedAt` у постоянного в версии 3» список разрешений остаётся прежним (`Permissions.test.tsx:240`). Ограничение не нарушено.
3. **Операции затрагивают только выбранные разрешения.** `applyRevoke` отображает список и меняет только запись с выбранным идентификатором (`src/app/permissions.ts:84-92`); `removePermission` по-прежнему фильтрует по идентификатору (`:73-76`). Тесты `src/app/permissions.test.ts:114-137` подтверждают удаление ровно одной записи, а `:140-166` — что отзыв не трогает другие разрешения, пользователей, группы и сервисы. Ограничение не нарушено.
4. **Отзыв одного разрешения сохраняет независимые источники.** Фильтр активности с `revokedAt` применяется до разделения на прямые и групповые источники (`src/domain/access.ts:50-67`), поэтому отзыв прямого временного не удаляет групповой источник. Это проверено в домене (`src/domain/access.test.ts:385-425,452-479`) и на экране: после отзыва прямого Анна сохраняет доступ через «Бухгалтерию» (`src/components/App.test.tsx:583`), второе временное продолжает действовать (`:594`), отзыв группового закрывает доступ (`:626`). Исходное следствие СБ (удаление `p1` сохраняет `p2`) остаётся зелёным (`src/app/permissions.test.ts:120`, `src/components/Permissions.test.tsx:107`). Ограничение не нарушено.

## В. Архитектурные правила

1. **Единый модуль расчёта.** Доступ считает только `src/domain/access.ts`; экран берёт ответ из `checkAccess` (`src/components/App.tsx:37`) и не пересчитывает его. Новых расчётов в компонентах нет. Не нарушено.
2. **Момент расчёта передаётся явно.** В `src/domain/access.ts` нет `Date.now()` и `new Date()` без аргументов; момент приходит параметром `at`. Текущее время для начального `evaluationTime` берёт слой приложения (`src/app/index.ts:87-89`), `applyRevoke` и `formatRevokedTerm` работают с переданными строками. Не нарушено.
3. **Компоненты обращаются к конфигурации только через слой приложения.** `src/components/App.tsx:3-4` и `src/components/PermissionsPanel.tsx:3-4` импортируют значения и типы из `../app`; в `src/components` нет импортов `src/domain` и обращений к `localStorage`. Не нарушено.
4. **Граница типов.** `revokedAt` объявлен в доменном `Permission` (`src/domain/model.ts:18`) и реэкспортируется из `src/app/index.ts:17`. `RevokeResult` объявлен в слое приложения рядом с `GrantResult` (`src/app/index.ts:19-27`). Компоненты импортируют все типы из `../app`. Не нарушено.

## Г. Соответствие ADR `0001-time-representation.md`

- **Формат хранения.** `revokedAt` — строка UTC, импорт принимает только `YYYY-MM-DDTHH:mm:ss[.sss]Z`, нормализует к `.sssZ` и отвергает строки без зоны, со смещением и несуществующие даты (`src/app/config-file.ts:97-119`, `:176-182`). Форма отзыва пишет `parsed.instant.toISOString()` (`src/app/index.ts:162`), `applyRevoke` нормализует повторно (`src/app/permissions.ts:7-10,92`).
- **Чтение и показ времени.** Поле `permission-revoked-at` — локальное `datetime-local`, перевод в UTC делает слой приложения через тот же `parseLocalDateTime` (`src/app/index.ts:66-79`); термин отзыва показывается в поясе браузера с именем IANA и смещением UTC (`src/app/term.ts:23-35`). Пропущенный и повторяющийся час дают те же сообщения, что у `checkAccess` (`src/app/index.test.tsx:276`).
- **Включение границ.** Отзыв действует с момента включительно: `at < revokedAt`; при `at = revokedAt` доступа нет (`src/domain/access.ts:47`), что зеркально полуоткрытому концу интервала. Тесты: `src/domain/access.test.ts:263,273,328`.
- **Один файл — один ответ.** В расчёт попадают только канонические UTC-моменты; сравнение идёт по абсолютным значениям (`src/domain/access.ts:16-19`). Круговая проверка версии 3 с отозванным сохраняет тот же момент (`src/app/config-file.test.ts:386`).
- Замечание без номера находки: в тексте ADR остались «Формат файла — версия 2» и «Старое приложение отвергает файл версии 2» (`docs/adr/0001-time-representation.md:15,32-33`), тогда как `CONFIG_VERSION = 3` (`src/app/config-file.ts:23`). `proposal.md:42` прямо фиксирует, что ADR не меняется, а design.md:74 оговаривает, что версия теперь 3; поэтому это расхождение документов, а не нарушение реализацией правил времени.

## Д. Покрытие сценариев спецификации

### `access-calculation`

| Сценарий | Тест в диффе |
| --- | --- |
| Начало интервала включено | `src/domain/access.test.ts:124` |
| Окончание интервала не включено | `src/domain/access.test.ts:150` |
| Момент внутри интервала | `src/domain/access.test.ts:137` |
| Внутри интервала до момента отзыва | `src/domain/access.test.ts:253` |
| В момент отзыва доступа уже нет | `src/domain/access.test.ts:263` |
| Только начало интервала | `src/domain/access.test.ts:488` |
| Только окончание интервала | `src/domain/access.test.ts:502` |
| Неразбираемая граница | `src/domain/access.test.ts:516` |
| Начало не раньше окончания в модели | `src/domain/access.test.ts:531` |
| Неразбираемый момент отзыва | `src/domain/access.test.ts:345` |
| Постоянное разрешение с `revokedAt` — дефект | `src/domain/access.test.ts:363` |
| Постоянное разрешение в прошлом и будущем | `src/domain/access.test.ts:109` |
| До начала интервала остаётся постоянный источник | `src/domain/access.test.ts:160` |
| После окончания остаётся постоянный источник | `src/domain/access.test.ts:173` |
| Без постоянного источника доступа нет | `src/domain/access.test.ts:186` |
| Отзыв временного группового убирает только групповой источник | `src/domain/access.test.ts:416` |
| Отзыв одного из двух временных оставляет второе | `src/domain/access.test.ts:452` |
| Внутри интервала после отзыва доступа нет | `src/domain/access.test.ts:273` |
| Отзыв до начала интервала — никогда не действует | `src/domain/access.test.ts:302` |
| Отзыв после окончания на расчёт не влияет | `src/domain/access.test.ts:318` |
| Запись остаётся после отзыва | `src/app/permissions.test.ts:140` |
| После отзыва прямого остаётся групповой источник | `src/components/App.test.tsx:583` (через единый `calculateAccess`) |

### `config-import`

| Сценарий | Тест в диффе |
| --- | --- |
| Экспорт пишет целочисленную версию | `src/app/config-file.test.ts:14,21` |
| Пустая конфигурация допустима | `src/app/config-file.test.ts:46` |
| Экспорт без отозванных не содержит `revokedAt` | `src/app/config-file.test.ts:402`, `src/components/Permissions.test.tsx:376` |
| Экспорт с отозванным содержит канонический момент | `src/components/Permissions.test.tsx:385` |
| Круговая проверка учебных данных | `src/app/config-file.test.ts:40` |
| Круговая проверка временного разрешения | `src/app/config-file.test.ts:25` |
| Круговая проверка версии 3 с отозванным | `src/app/config-file.test.ts:386` |
| Лишние поля не мешают импорту | `src/app/config-file.test.ts:52` |
| Поля интервала в файле версии 1 | `src/app/config-file.test.ts:103` |
| Ключ `revokedAt` в версии 1 или 2 | `src/app/config-file.test.ts:295,305` |
| `revokedAt` у постоянного разрешения в версии 3 | `src/app/config-file.test.ts:315`, `src/components/Permissions.test.tsx:240` |
| Текст не является JSON | `src/app/config-file.test.ts:63` |
| Корень не объект | `src/app/config-file.test.ts:67` |
| Версия отсутствует или нецелая | `src/app/config-file.test.ts:74,80` |
| Версия новее поддерживаемой | `src/app/config-file.test.ts:86` |
| Версия меньше единицы | `src/app/config-file.test.ts:97` |
| Одиночная граница в версии 2 | `src/app/config-file.test.ts:203`, но файл собирается версией 3 — находка №2 |
| Обе границы пусты (версия 2) | `src/app/config-file.test.ts:92` (учебные данные без границ) |
| Одиночная граница в версии 3 | `src/app/config-file.test.ts:203` |
| Канонический момент отзыва принят | `src/app/config-file.test.ts:363` |
| Строка отзыва без зоны отклонена | `src/app/config-file.test.ts:351` |
| Отзыв раньше начала интервала принимается | `src/app/config-file.test.ts:328` |
| Файл версии 2 с временными разрешениями без `revokedAt` | `src/components/Permissions.test.tsx:183`, `src/app/storage.test.ts:62` |
| Отзыв — чистая трансформация конфигурации | `src/app/permissions.test.ts:140` |
| Неизвестный идентификатор не меняет конфигурацию | `src/app/permissions.test.ts:162` |
| Повторный отзыв не перезаписывает момент | `src/app/permissions.test.ts:153` |
| Отозванное разрешение остаётся дубликатом | `src/app/permissions.test.ts:168` |
| Новый интервал после отзыва создаёт запись | `src/app/permissions.test.ts:178` |

### `temporary-permissions`

| Сценарий | Тест в диффе |
| --- | --- |
| Срок временного разрешения виден | `src/components/Permissions.test.tsx:58` |
| У постоянного разрешения срока нет | `src/components/Permissions.test.tsx:67` |
| Временное разрешение рядом с постоянным | `src/components/App.test.tsx:406` |
| Повтор идентичного временного разрешения | `src/components/App.test.tsx:420` |
| Разные интервалы не дубликаты | `src/components/App.test.tsx:435` |
| Отозванное — дубликат, новый интервал выдаётся | `src/app/permissions.test.ts:168,178` (правило слоя приложения) |
| Постоянные идентификаторы доступны при открытии | `src/components/App.test.tsx:654`, `src/components/Permissions.test.tsx:67,107` (`permission-item-p1`, `permission-remove-p1`) |
| Источники доступа сохраняют идентификатор | `src/components/App.test.tsx:673` |
| Сообщение формы сохраняет идентификатор | `src/components/App.test.tsx:673` |
| Статус импорта сохраняет идентификатор | `src/components/App.test.tsx:673`, текст — `src/components/Permissions.test.tsx:169` |
| Кнопка отзыва у временного, термины и поле присутствуют | `src/components/Permissions.test.tsx:263,272`, `src/components/App.test.tsx:693` |
| У отозванного кнопки нет, термин есть | `src/components/Permissions.test.tsx:300,341` |
| Момент отзыва виден отдельным элементом | `src/components/Permissions.test.tsx:300`, `src/app/term.test.ts:43` |
| У постоянного и неотозванного термина отзыва нет | `src/app/term.test.ts:56,65`; на экране неотозванный — `src/components/App.test.tsx:693` |
| Кнопка отзыва нажимается, запись остаётся | `src/components/Permissions.test.tsx:282` |
| У постоянного разрешения кнопки отзыва нет | `src/components/Permissions.test.tsx:263` |
| Одно поле `permission-revoked-at` | `src/components/Permissions.test.tsx:272` |
| Пустое поле берёт момент из `evaluation-time` | `src/app/index.test.tsx:208` (граница слоя приложения) |
| Пустое поле при пустом `evaluation-time` | `src/app/index.test.tsx:261`, `src/components/Permissions.test.tsx:324` |
| Несуществующее местное время в поле отзыва | `src/app/index.test.tsx:276` |
| Неоднозначное местное время в поле отзыва | `src/app/index.test.tsx:276` |
| Неизвестный идентификатор — явная ошибка | `src/app/index.test.tsx:293` |
| Отзыв постоянного разрешения — явная ошибка | `src/app/index.test.tsx:306` |
| Повторный отзыв не меняет момент | `src/app/index.test.tsx:235,322` |
| До момента отзыва доступ есть с источником | `src/components/App.test.tsx:563` |
| С момента отзыва доступа нет, источники скрыты | `src/components/App.test.tsx:573` |
| После отзыва прямого остаётся только групповой источник | `src/components/App.test.tsx:583` |
| Второе временное разрешение продолжает давать доступ | `src/components/App.test.tsx:594` |
| Отзыв временного группового действует на участников | `src/components/App.test.tsx:626` |
| Импорт файла версии 1 | `src/components/Permissions.test.tsx:169` |
| Импорт версии 2 с временными разрешениями без `revokedAt` | `src/components/Permissions.test.tsx:183` |
| Экспорт без отозванных не содержит `revokedAt` | `src/components/Permissions.test.tsx:376` |
| Круговая проверка версии 3 с отозванным | `src/components/Permissions.test.tsx:203` |

## Е. Дополнительные проверки по заданию

1. **Регрессия сообщения валидации формата даты при выдаче разрешения.** Есть. В `main` (`src/app/index.ts:46-55`, строка 53) причина `format` при выдаче давала «Укажите корректное время» (это же зафиксировано в `openspec/changes/archive/2026-11-29-temporary-access/design.md:83`). В HEAD общий `invalidMoment` возвращает «Укажите момент расчёта» (`src/app/index.ts:55-63`, строка 62) и используется и в `grantPermission` (`:124,128`), и в отзыве. Теста на формат при выдаче нет, поэтому регрессия прошла незамеченной. Находка №1.
2. **Покрытие тестами импорта конфигурации версии 2.** Приём файла версии 2 с временными разрешениями без `revokedAt` покрыт на экране (`src/components/Permissions.test.tsx:183`: `import-status` появился, кнопка отзыва у временного, отсутствие у постоянного, доступ внутри интервала; текст «Конфигурация заменена» утверждается в соседнем тесте версии 1 — `:169`) и при загрузке из браузера (`src/app/storage.test.ts:62`). Отказ `revokedAt` в версии 2 покрыт отдельно (`src/app/config-file.test.ts:305`). Но блок `describe("интервалы в файле версии 2")` после повышения версии собирает файл версии 3, поэтому сценарий «Одиночная граница в версии 2» в действительности не проверяется. Находка №2.
3. **Покрытие тестами отзыва с пустым полем момента отзыва.** Покрыто на границе слоя приложения: пустое поле при валидном `evaluation-time` пишет `revokedAt` из него (`src/app/index.test.tsx:208`), пустое поле при пустом `evaluation-time` даёт «Укажите момент расчёта» и не меняет конфигурацию (`:261`), то же на экране — `src/components/Permissions.test.tsx:324`. Отдельного экранного теста «пустое поле + заполненный `evaluation-time`» нет, но design.md относит разбор пустого значения к `index.test.tsx`, а экран только передаёт строку; это не находка.

## Находки

| № | Серьёзность | Где | Что нарушено | Пункт требования | Решение |
| --- | --- | --- | --- | --- | --- |
| 1 | medium | `src/app/index.ts:55-63`, вызовы `:124,128` | Общий `invalidMoment` изменил сообщение причины `format` не только у отзыва, но и у выдачи разрешения: в `main` было «Укажите корректное время», в HEAD — «Укажите момент расчёта». Пользователь формы выдачи получает текст про момент расчёта, которого в этой форме нет. Артефакты меняют только сообщения отзыва; теста на формат даты при выдаче в диффе нет, поэтому регрессия не поймана. | `openspec/changes/early-revoke/proposal.md:12` (сообщения меняются только у `revokePermission`); `openspec/changes/archive/2026-11-29-temporary-access/design.md:83` (для выдачи — «Укажите корректное время»); `tasks.md:17` (2.2) | |
| 2 | medium | `src/app/config-file.test.ts:5-9,174,203` | Хелпер `parseWith` собирает файл через `exportConfig`, а после повышения `CONFIG_VERSION` до 3 это файл версии 3. Весь блок `describe("интервалы в файле версии 2")`, включая «отвергает одиночную границу», фактически проверяет версию 3. Сценарий «Одиночная граница в версии 2» не воспроизводится; приём версии 2 с временными разрешениями покрыт только экранным и storage-тестами, а отказ по границам в версии 2 — нет. | `openspec/changes/early-revoke/specs/config-import/spec.md:101-108` (Requirement и сценарий «Одиночная граница в версии 2»); `tasks.md:18` (2.3) | |
| 3 | low | `src/app/term.ts:23-28`, `src/components/PermissionsPanel.tsx:115-119` | `formatRevokedTerm` возвращает строку для любого разбираемого `revokedAt`, а панель рендерит термин по одному этому признаку. У постоянного разрешения с `revokedAt` (дефект, который домен считает неактивным и который отклоняет импорт версии 3) появится `permission-revoked-term-<id>`, хотя спецификация требует отсутствия термина у постоянного разрешения. Через импорт, `seed` и интерфейс такую конфигурацию не получить, поэтому серьёзность low. | `openspec/changes/early-revoke/specs/temporary-permissions/spec.md:87-89,96-99` (термин только у отозванного временного; у постоянного MUST отсутствовать) | |

## Итог

- high: 0
- medium: 2
- low: 1
- всего: 3
- открыто: 3
- исправлено: 0
- отклонено: 0
