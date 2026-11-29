import type { Config, Group, Permission, Service, User } from "../domain/model";

// Формат файла конфигурации (JSON, одинаковый для экспорта, импорта и хранения в браузере):
//   {
//     "version": 3,                                   целое число, поддерживаются 1, 2 и 3
//     "users": [{ "id", "name", "groupIds": [groupId] }],
//     "groups": [{ "id", "name" }],
//     "services": [{ "id", "name" }],
//     "permissions": [{
//       "id", "subject": { "type": "user" | "group", "id" }, "serviceId",
//       "validFrom"?: UTC, "validUntil"?: UTC,        обе границы или ни одной (версии 2 и 3)
//       "revokedAt"?: UTC                            момент досрочного отзыва, только у временного (версия 3)
//     }]
//   }
// Идентификаторы внутри списка уникальны. Разрешения и участие в группах ссылаются на
// существующие записи, иначе файл отвергается целиком. Неизвестные поля игнорируются: новые
// поля добавляются как необязательные, версия растёт только при несовместимой правке.
// Файл версии 1 не знает интервалов: собственные ключи validFrom и validUntil в нём — ошибка.
// Файлы версий 1 и 2 не знают отзыва: собственный ключ revokedAt в них — ошибка. В версии 3
// собственный ключ revokedAt у постоянного разрешения (без обеих границ) — ошибка: дефект не
// превращается в бессрочный доступ. Положение revokedAt относительно интервала не проверяется.

export const CONFIG_VERSION = 3;

export type ParseResult = { ok: true; config: Config } | { ok: false; errors: string[] };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

export const exportConfig = (config: Config): string =>
  JSON.stringify({ version: CONFIG_VERSION, ...config }, null, 2);

const readList = <T>(
  root: Json,
  key: string,
  errors: string[],
  readItem: (item: Json, where: string, errors: string[]) => T | null,
): T[] => {
  const list = root[key];
  if (!Array.isArray(list)) {
    errors.push(`Поле ${key} должно быть списком`);
    return [];
  }
  const items: T[] = [];
  const ids = new Set<string>();
  list.forEach((item, index) => {
    const where = `${key}[${index}]`;
    if (!isObject(item)) {
      errors.push(`${where}: запись должна быть объектом`);
      return;
    }
    const before = errors.length;
    const read = readItem(item, where, errors);
    if (read === null || errors.length > before) {
      return;
    }
    const id = (read as { id: string }).id;
    if (ids.has(id)) {
      errors.push(`${where}: идентификатор «${id}» уже занят`);
      return;
    }
    ids.add(id);
    items.push(read);
  });
  return items;
};

const readText = (item: Json, field: string, where: string, errors: string[]): string => {
  const value = item[field];
  if (!isText(value)) {
    errors.push(`${where}: поле ${field} должно быть непустой строкой`);
    return "";
  }
  return value;
};

const readNamed = (item: Json, where: string, errors: string[]): Group | Service => ({
  id: readText(item, "id", where, errors),
  name: readText(item, "name", where, errors),
});

const readUser = (item: Json, where: string, errors: string[]): User => {
  const { groupIds } = item;
  if (!Array.isArray(groupIds) || !groupIds.every(isText)) {
    errors.push(`${where}: поле groupIds должно быть списком строк`);
  }
  return {
    ...readNamed(item, where, errors),
    groupIds: Array.isArray(groupIds) ? groupIds.filter(isText) : [],
  };
};

const UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/** Каноническая граница интервала: `YYYY-MM-DDTHH:mm:ss[.sss]Z` с существующей датой. */
const readUtcInstant = (
  value: unknown,
  where: string,
  field: string,
  errors: string[],
): string | null => {
  const message = `${where}: поле ${field} должно быть моментом UTC`;
  if (typeof value !== "string" || !UTC_PATTERN.test(value)) {
    errors.push(message);
    return null;
  }
  const normalized = value.includes(".") ? value : value.replace(/Z$/, ".000Z");
  const milliseconds = Date.parse(value);
  // Круговая сверка отсекает 2026-02-30 и 25:00, которые Date.parse молча принимает.
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== normalized) {
    errors.push(message);
    return null;
  }
  return normalized;
};

const readPermission = (
  item: Json,
  where: string,
  errors: string[],
  version: number,
): Permission | null => {
  const { subject } = item;
  if (!isObject(subject)) {
    errors.push(`${where}: поле subject должно быть объектом`);
    return null;
  }
  if (subject.type !== "user" && subject.type !== "group") {
    errors.push(`${where}: тип субъекта должен быть user или group`);
    return null;
  }
  if (version === 1 && (Object.hasOwn(item, "validFrom") || Object.hasOwn(item, "validUntil"))) {
    errors.push(`${where}: поля validFrom и validUntil не поддерживаются в версии 1`);
    return null;
  }
  const hasRevokedAt = Object.hasOwn(item, "revokedAt");
  if (version < 3 && hasRevokedAt) {
    errors.push(`${where}: поле revokedAt не поддерживается в версии ${version}`);
    return null;
  }
  const base: Permission = {
    id: readText(item, "id", where, errors),
    subject: { type: subject.type, id: readText(subject, "id", `${where}.subject`, errors) },
    serviceId: readText(item, "serviceId", where, errors),
  };
  if (version === 1) {
    return base;
  }

  const hasFrom = Object.hasOwn(item, "validFrom");
  const hasUntil = Object.hasOwn(item, "validUntil");
  if (hasFrom !== hasUntil) {
    errors.push(`${where}: нужны обе границы интервала validFrom и validUntil`);
    return null;
  }
  if (!hasFrom) {
    if (hasRevokedAt) {
      errors.push(`${where}: поле revokedAt не поддерживается у постоянного разрешения`);
      return null;
    }
    return base;
  }
  const validFrom = readUtcInstant(item.validFrom, where, "validFrom", errors);
  const validUntil = readUtcInstant(item.validUntil, where, "validUntil", errors);
  if (validFrom === null || validUntil === null) {
    return null;
  }
  if (Date.parse(validFrom) >= Date.parse(validUntil)) {
    errors.push(`${where}: начало интервала должно быть раньше окончания`);
    return null;
  }
  const revokedAt = hasRevokedAt
    ? readUtcInstant(item.revokedAt, where, "revokedAt", errors)
    : undefined;
  if (revokedAt === null) {
    return null;
  }
  return { ...base, validFrom, validUntil, revokedAt };
};

const checkReferences = (config: Config, source: Json, errors: string[]): void => {
  const groups = new Set(config.groups.map(({ id }) => id));
  const users = new Set(config.users.map(({ id }) => id));
  const services = new Set(config.services.map(({ id }) => id));
  // Индексы берём из исходного списка, чтобы они совпадали с позицией в файле.
  const position = <T extends { id: string }>(key: string, item: T): number =>
    (source[key] as Json[]).findIndex((candidate) => candidate.id === item.id);

  for (const user of config.users) {
    for (const groupId of user.groupIds) {
      if (!groups.has(groupId)) {
        errors.push(`users[${position("users", user)}]: нет группы «${groupId}»`);
      }
    }
  }
  for (const permission of config.permissions) {
    const where = `permissions[${position("permissions", permission)}]`;
    const { subject } = permission;
    if (subject.type === "user" && !users.has(subject.id)) {
      errors.push(`${where}: нет пользователя «${subject.id}»`);
    }
    if (subject.type === "group" && !groups.has(subject.id)) {
      errors.push(`${where}: нет группы «${subject.id}»`);
    }
    if (!services.has(permission.serviceId)) {
      errors.push(`${where}: нет сервиса «${permission.serviceId}»`);
    }
  }
};

/** Проверяет файл целиком и ничего не меняет. Либо готовая конфигурация, либо список причин. */
export const parseConfigFile = (text: string): ParseResult => {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return { ok: false, errors: ["Файл не разбирается как JSON"] };
  }
  if (!isObject(root)) {
    return { ok: false, errors: ["Файл должен содержать объект конфигурации"] };
  }
  const { version } = root;
  if (typeof version !== "number" || !Number.isInteger(version)) {
    return { ok: false, errors: ["Нет поля version с целым числом"] };
  }
  if (version > CONFIG_VERSION) {
    return {
      ok: false,
      errors: [`Версия формата ${version} новее поддерживаемой ${CONFIG_VERSION}`],
    };
  }
  if (version < 1) {
    return { ok: false, errors: [`Неподдерживаемая версия формата ${version}`] };
  }

  const errors: string[] = [];
  const config: Config = {
    users: readList(root, "users", errors, readUser),
    groups: readList(root, "groups", errors, readNamed),
    services: readList(root, "services", errors, readNamed),
    permissions: readList(root, "permissions", errors, (item, where, itemErrors) =>
      readPermission(item, where, itemErrors, version),
    ),
  };
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  checkReferences(config, root, errors);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config };
};
