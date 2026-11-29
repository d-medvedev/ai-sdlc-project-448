import type { Config, Permission } from "./model";

export type AccessQuery = {
  userId: string;
  serviceId: string;
  /** Момент расчёта. Модуль не читает часы, время приходит от вызывающего. */
  at: Date;
};

export type AccessSource =
  | { kind: "direct"; permissionId: string }
  | { kind: "group"; permissionId: string; groupId: string };

export type AccessResult = { granted: boolean; sources: AccessSource[] };

const momentOf = (value: string): number | null => {
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : null;
};

// Постоянное разрешение — только отсутствие обеих границ. Неполный или испорченный интервал
// неактивен: дефект данных не должен превращаться в бессрочный доступ. Отзыв действует с
// момента включительно (at >= revokedAt → нет доступа); неразбираемый revokedAt и revokedAt у
// постоянного (дефект) — неактивно.
const isActive = (permission: Permission, at: Date): boolean => {
  const { validFrom, validUntil, revokedAt } = permission;
  const moment = at.getTime();

  if (validFrom === undefined && validUntil === undefined) {
    return revokedAt === undefined;
  }
  if (validFrom === undefined || validUntil === undefined) {
    return false;
  }
  const from = momentOf(validFrom);
  const until = momentOf(validUntil);
  if (from === null || until === null || from >= until) {
    return false;
  }
  if (revokedAt === undefined) {
    return from <= moment && moment < until;
  }
  const revoked = momentOf(revokedAt);
  if (revoked === null) {
    return false;
  }
  return from <= moment && moment < until && moment < revoked;
};

export const calculateAccess = (config: Config, query: AccessQuery): AccessResult => {
  const user = config.users.find((candidate) => candidate.id === query.userId);
  const groupIds = user?.groupIds ?? [];
  const forService = config.permissions.filter(
    (permission) => permission.serviceId === query.serviceId && isActive(permission, query.at),
  );

  const direct: AccessSource[] = forService
    .filter(({ subject }) => subject.type === "user" && subject.id === query.userId)
    .map(({ id }) => ({ kind: "direct", permissionId: id }));
  const viaGroups: AccessSource[] = forService
    .filter(({ subject }) => subject.type === "group" && groupIds.includes(subject.id))
    .map(({ id, subject }) => ({ kind: "group", permissionId: id, groupId: subject.id }));

  // Прямые источники идут первыми, групповые следуют в порядке разрешений.
  const sources = [...direct, ...viaGroups];

  return { granted: sources.length > 0, sources };
};
