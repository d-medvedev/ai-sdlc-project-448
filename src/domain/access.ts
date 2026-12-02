import type { Config, Permission } from "./model";

export type AccessQuery = {
  userId: string;
  serviceId: string;
  /** Момент расчёта. Модуль не читает часы, время приходит от вызывающего. */
  at: Date;
};

/** Состояние корректного разрешения на выбранный момент. */
export type PermissionState = "active" | "pending" | "expired" | "revoked";

export type AccessSource =
  | { kind: "direct"; permissionId: string }
  | { kind: "group"; permissionId: string; groupId: string };

export type AccessResult = { granted: boolean; sources: AccessSource[] };

export type ExplanationItem = AccessSource & { status: PermissionState };

export type AccessExplanation = { items: ExplanationItem[] };

const momentOf = (value: string): number | null => {
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : null;
};

/**
 * Единственное определение состояния разрешения. Порядок проверки фиксирован: active,
 * revoked, pending, expired. Дефектные записи не получают ни одного из четырёх состояний и
 * возвращают `"invalid"` — неполный или испорченный интервал не должен превращаться в доступ.
 */
export const permissionState = (permission: Permission, at: Date): PermissionState | "invalid" => {
  const { validFrom, validUntil, revokedAt } = permission;
  const moment = at.getTime();

  // Постоянное разрешение — только отсутствие обеих границ. Отзыв у постоянного (дефект) неактивен.
  if (validFrom === undefined && validUntil === undefined) {
    return revokedAt === undefined ? "active" : "invalid";
  }
  if (validFrom === undefined || validUntil === undefined) {
    return "invalid";
  }
  const from = momentOf(validFrom);
  const until = momentOf(validUntil);
  if (from === null || until === null || from >= until) {
    return "invalid";
  }
  let revoked: number | undefined;
  if (revokedAt !== undefined) {
    const parsed = momentOf(revokedAt);
    if (parsed === null) {
      return "invalid";
    }
    revoked = parsed;
  }

  if (from <= moment && moment < until && (revoked === undefined || moment < revoked)) {
    return "active";
  }
  if (revoked !== undefined && moment >= revoked && revoked < until) {
    return "revoked";
  }
  if (moment < from) {
    return "pending";
  }
  return "expired";
};

type RelatedPermission = { permission: Permission; source: AccessSource };

/** Связанные разрешения пары: прямые, затем групповые, в порядке конфигурации. */
const relatedPermissions = (config: Config, query: AccessQuery): RelatedPermission[] => {
  const user = config.users.find((candidate) => candidate.id === query.userId);
  const groupIds = user?.groupIds ?? [];
  const forService = config.permissions.filter(
    (permission) => permission.serviceId === query.serviceId,
  );

  const direct: RelatedPermission[] = forService
    .filter(({ subject }) => subject.type === "user" && subject.id === query.userId)
    .map((permission) => ({
      permission,
      source: { kind: "direct", permissionId: permission.id },
    }));
  const viaGroups: RelatedPermission[] = forService.flatMap((permission): RelatedPermission[] => {
    const { subject } = permission;
    if (subject.type !== "group" || !groupIds.includes(subject.id)) {
      return [];
    }
    return [
      {
        permission,
        source: { kind: "group", permissionId: permission.id, groupId: subject.id },
      },
    ];
  });

  return [...direct, ...viaGroups];
};

export const calculateAccess = (config: Config, query: AccessQuery): AccessResult => {
  const sources = relatedPermissions(config, query)
    .filter(({ permission }) => permissionState(permission, query.at) === "active")
    .map(({ source }) => source);

  return { granted: sources.length > 0, sources };
};

export const explainAccess = (config: Config, query: AccessQuery): AccessExplanation => {
  const items: ExplanationItem[] = [];
  for (const { permission, source } of relatedPermissions(config, query)) {
    const status = permissionState(permission, query.at);
    if (status !== "invalid") {
      items.push({ ...source, status });
    }
  }
  return { items };
};
