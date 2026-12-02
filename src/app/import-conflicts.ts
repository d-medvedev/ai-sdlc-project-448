import type { Config, Permission } from "../domain/model";
import { isSamePermission } from "./permissions";

export type ImportConflictCorrection = { permissionId: string };

export type ImportConflictResult = {
  config: Config;
  corrections: ImportConflictCorrection[];
};

const momentOf = (value: string): number | null => {
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : null;
};

/**
 * Разрешает конфликты отзывов между текущей конфигурацией и файлом импорта.
 * Отзыв «липкий»: побеждает самый ранний разбираемый момент из совпавших записей.
 * Остальные поля, порядок и `id` берутся из файла; часы не читаются.
 */
export const resolveImportConflicts = (current: Config, incoming: Config): ImportConflictResult => {
  const corrections: ImportConflictCorrection[] = [];
  const permissions = incoming.permissions.map((permission: Permission) => {
    const matches = current.permissions.filter((candidate) =>
      isSamePermission(candidate, permission),
    );
    const moments: { value: string; moment: number }[] = [];
    for (const match of [...matches, permission]) {
      if (match.revokedAt === undefined) {
        continue;
      }
      const moment = momentOf(match.revokedAt);
      if (moment !== null) {
        moments.push({ value: new Date(moment).toISOString(), moment });
      }
    }
    if (moments.length === 0) {
      return permission;
    }
    const earliest = moments.reduce((left, right) => (right.moment < left.moment ? right : left));
    if (permission.revokedAt === earliest.value) {
      return permission;
    }
    corrections.push({ permissionId: permission.id });
    return { ...permission, revokedAt: earliest.value };
  });

  return {
    config: {
      users: incoming.users,
      groups: incoming.groups,
      services: incoming.services,
      permissions,
    },
    corrections,
  };
};
