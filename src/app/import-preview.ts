import type { Config, Group, Permission, Service, User } from "../domain/model";
import type { ImportConflictResult } from "./import-conflicts";
import { isSamePermission } from "./permissions";

export type PreviewPermissionKind = "added" | "removed" | "changed" | "kept";

export type PreviewPermission = {
  kind: PreviewPermissionKind;
  permissionId: string;
  /** Запись target для added/changed/kept, current для removed. */
  permission: Permission;
  /** Для changed — запись current, чтобы показать прежние значения. */
  previous?: Permission;
};

export type EntityChange = {
  id: string;
  beforeName?: string;
  afterName?: string;
  beforeGroupIds?: string[];
  afterGroupIds?: string[];
};

export type PreviewEntityKind = "users" | "groups" | "services";

export type PreviewEntitySummary = {
  kind: PreviewEntityKind;
  added: EntityChange[];
  removed: EntityChange[];
  changed: EntityChange[];
};

export type ImportDiff = {
  permissions: PreviewPermission[];
  entities: PreviewEntitySummary[];
};

const canonical = (value: string | undefined): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : value;
};

const sameSubject = (left: Permission, right: Permission): boolean =>
  left.subject.type === right.subject.type && left.subject.id === right.subject.id;

/**
 * Содержимое разрешения для diff. `id` в сравнении не участвует: идентичность записи
 * и семантическая идентичность разрешения для сохранения отзыва разделены.
 */
export const samePermissionContent = (left: Permission, right: Permission): boolean =>
  sameSubject(left, right) &&
  left.serviceId === right.serviceId &&
  canonical(left.validFrom) === canonical(right.validFrom) &&
  canonical(left.validUntil) === canonical(right.validUntil) &&
  canonical(left.revokedAt) === canonical(right.revokedAt);

const sameRevokedAt = (left: Permission, right: Permission): boolean =>
  left.revokedAt !== undefined &&
  right.revokedAt !== undefined &&
  canonical(left.revokedAt) === canonical(right.revokedAt);

const sameGroupIds = (left: string[], right: string[]): boolean => {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === rightSet.size && [...leftSet].every((id) => rightSet.has(id));
};

const namedChange = (before: Group | Service, after: Group | Service): EntityChange => ({
  id: after.id,
  beforeName: before.name,
  afterName: after.name,
});

const userChange = (before: User, after: User): EntityChange => ({
  id: after.id,
  beforeName: before.name,
  afterName: after.name,
  beforeGroupIds: before.groupIds,
  afterGroupIds: after.groupIds,
});

const diffNamed = <T extends Group | Service>(
  kind: "groups" | "services",
  current: T[],
  target: T[],
): PreviewEntitySummary => {
  const currentById = new Map(current.map((item) => [item.id, item]));
  const targetById = new Map(target.map((item) => [item.id, item]));
  const added = target
    .filter((item) => !currentById.has(item.id))
    .map((item) => ({
      id: item.id,
      afterName: item.name,
    }));
  const removed = current
    .filter((item) => !targetById.has(item.id))
    .map((item) => ({
      id: item.id,
      beforeName: item.name,
    }));
  const changed: EntityChange[] = [];
  for (const before of current) {
    const after = targetById.get(before.id);
    if (after !== undefined && after.name !== before.name) {
      changed.push(namedChange(before, after));
    }
  }
  return { kind, added, removed, changed };
};

const diffUsers = (current: User[], target: User[]): PreviewEntitySummary => {
  const currentById = new Map(current.map((item) => [item.id, item]));
  const targetById = new Map(target.map((item) => [item.id, item]));
  const added = target
    .filter((item) => !currentById.has(item.id))
    .map((item) => ({
      id: item.id,
      afterName: item.name,
      afterGroupIds: item.groupIds,
    }));
  const removed = current
    .filter((item) => !targetById.has(item.id))
    .map((item) => ({
      id: item.id,
      beforeName: item.name,
      beforeGroupIds: item.groupIds,
    }));
  const changed: EntityChange[] = [];
  for (const before of current) {
    const after = targetById.get(before.id);
    if (
      after !== undefined &&
      (after.name !== before.name || !sameGroupIds(before.groupIds, after.groupIds))
    ) {
      changed.push(userChange(before, after));
    }
  }
  return { kind: "users", added, removed, changed };
};

const hasChanges = (summary: PreviewEntitySummary): boolean =>
  summary.added.length > 0 || summary.removed.length > 0 || summary.changed.length > 0;

/**
 * Классифицирует различия между текущей конфигурацией и результатом подтверждения импорта.
 * `kept` берётся только из `corrections` и потребляет не более одной текущей записи на строку.
 * Часы и браузерные API не читаются; входы не мутируются.
 */
export const diffImport = (
  current: Config,
  incoming: Config,
  merged: ImportConflictResult,
): ImportDiff => {
  const target = merged.config;
  const targetById = new Map(target.permissions.map((permission) => [permission.id, permission]));
  const consumed = new Set<number>();
  const keptIds = new Set<string>();
  const kept: PreviewPermission[] = [];

  for (const correction of merged.corrections) {
    const permission = targetById.get(correction.permissionId);
    if (permission === undefined) {
      continue;
    }
    keptIds.add(permission.id);
    const candidates = current.permissions
      .map((candidate, index) => ({ candidate, index }))
      .filter(
        ({ candidate, index }) => !consumed.has(index) && isSamePermission(candidate, permission),
      );
    const match =
      candidates.find(({ candidate }) => sameRevokedAt(candidate, permission)) ?? candidates[0];
    if (match !== undefined) {
      consumed.add(match.index);
    }
    kept.push({ kind: "kept", permissionId: permission.id, permission });
  }

  const changedIds = new Set<string>();
  const changed: PreviewPermission[] = [];
  const removed: PreviewPermission[] = [];

  current.permissions.forEach((permission, index) => {
    if (consumed.has(index)) {
      return;
    }
    const sameId = targetById.get(permission.id);
    if (sameId === undefined) {
      removed.push({ kind: "removed", permissionId: permission.id, permission });
      return;
    }
    changedIds.add(permission.id);
    if (!samePermissionContent(sameId, permission)) {
      changed.push({
        kind: "changed",
        permissionId: sameId.id,
        permission: sameId,
        previous: permission,
      });
    }
  });

  const added: PreviewPermission[] = target.permissions
    .filter((permission) => !keptIds.has(permission.id) && !changedIds.has(permission.id))
    .map((permission) => ({
      kind: "added" as const,
      permissionId: permission.id,
      permission,
    }));

  const entities = [
    diffUsers(current.users, target.users),
    diffNamed("groups", current.groups, target.groups),
    diffNamed("services", current.services, target.services),
  ].filter(hasChanges);

  return {
    permissions: [...added, ...removed, ...changed, ...kept],
    entities,
  };
};
