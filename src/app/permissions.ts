import type { Config, Subject } from "../domain/model";

export type PermissionInterval = { validFrom?: string; validUntil?: string };

const sameSubject = (left: Subject, right: Subject): boolean =>
  left.type === right.type && left.id === right.id;

const canonical = (value: string): string => {
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : value;
};

// Интервал считается заданным, только когда заполнены обе границы. Вызывающий код проверяет
// это до выдачи, поэтому одиночная граница сюда не доходит.
const normalizedInterval = (interval: PermissionInterval): PermissionInterval =>
  interval.validFrom !== undefined && interval.validUntil !== undefined
    ? {
        validFrom: canonical(interval.validFrom),
        validUntil: canonical(interval.validUntil),
      }
    : {};

const sameInterval = (left: PermissionInterval, right: PermissionInterval): boolean =>
  (left.validFrom === undefined ? undefined : canonical(left.validFrom)) ===
    (right.validFrom === undefined ? undefined : canonical(right.validFrom)) &&
  (left.validUntil === undefined ? undefined : canonical(left.validUntil)) ===
    (right.validUntil === undefined ? undefined : canonical(right.validUntil));

type PermissionMatch = {
  id?: string;
  subject: Subject;
  serviceId: string;
  validFrom?: string;
  validUntil?: string;
};

/**
 * Одно и то же разрешение: совпадают субъект, сервис и обе нормализованные границы.
 * Идентификатор не участвует. Постоянное и временное на одну пару различны.
 */
export const isSamePermission = (left: PermissionMatch, right: PermissionMatch): boolean =>
  sameSubject(left.subject, right.subject) &&
  left.serviceId === right.serviceId &&
  sameInterval(left, right);

const nextPermissionId = (config: Config): string => {
  const taken = new Set(config.permissions.map(({ id }) => id));
  let number = config.permissions.length + 1;
  while (taken.has(`p${number}`)) {
    number += 1;
  }
  return `p${number}`;
};

/**
 * Выдаёт разрешение на постоянный или заданный интервал. Дубликатом считается совпадение
 * получателя, сервиса и обеих нормализованных границ; постоянное и временное различны.
 */
export const addPermission = (
  config: Config,
  subject: Subject,
  serviceId: string,
  interval: PermissionInterval = {},
): Config => {
  const normalized = normalizedInterval(interval);
  const exists = config.permissions.some((permission) =>
    isSamePermission(permission, { subject, serviceId, ...normalized }),
  );
  if (exists) {
    return config;
  }
  return {
    ...config,
    permissions: [
      ...config.permissions,
      {
        id: nextPermissionId(config),
        subject: { ...subject },
        serviceId,
        ...normalized,
      },
    ],
  };
};

/** Снимает ровно одно разрешение по идентификатору. Остальные источники доступа не трогает. */
export const removePermission = (config: Config, permissionId: string): Config => ({
  ...config,
  permissions: config.permissions.filter(({ id }) => id !== permissionId),
});

/**
 * Отзывает временное разрешение: пишет первый канонический момент отзыва и больше не
 * перезаписывает его. При неизвестном идентификаторе возвращает конфигурацию без изменений.
 */
export const applyRevoke = (config: Config, permissionId: string, revokedAt: string): Config => {
  let changed = false;
  const permissions = config.permissions.map((permission) => {
    if (permission.id !== permissionId || permission.revokedAt !== undefined) {
      return permission;
    }
    changed = true;
    return { ...permission, revokedAt: canonical(revokedAt) };
  });

  return changed ? { ...config, permissions } : config;
};
