import { useState } from "react";
import { calculateAccess, explainAccess as explainAccessInDomain } from "../domain/access";
import type { AccessExplanation, AccessResult } from "../domain/access";
import type { Config, Permission, Subject } from "../domain/model";
import { exportConfig, parseConfigFile } from "./config-file";
import { resolveImportConflicts } from "./import-conflicts";
import { addPermission, applyRevoke, removePermission } from "./permissions";
import type { PermissionInterval } from "./permissions";
import { loadConfig, saveConfig } from "./storage";
import { formatRevokedTerm } from "./term";
import { formatLocalDateTime, parseLocalDateTime } from "./time";
import type { ParseReason } from "./time";

export { filterUsersByGroup, resolveSelectedUser } from "./group-filter";
export { formatPermissionTerm, formatRevokedTerm } from "./term";
export { applyRevoke, addPermission, removePermission } from "./permissions";

export type {
  AccessExplanation,
  AccessResult,
  AccessSource,
  ExplanationItem,
  PermissionState,
} from "../domain/access";
export type { Config, Group, Permission, Service, Subject, User } from "../domain/model";

export type GrantResult =
  | { kind: "granted" }
  | { kind: "exists" }
  | { kind: "invalid"; message: string };
export type RevokeResult =
  | { kind: "revoked" }
  | { kind: "already-revoked" }
  | { kind: "not-found"; message: string }
  | { kind: "invalid"; message: string };
export type AccessCheckResult = AccessResult | { error: string };
export type ExplanationCheckResult = AccessExplanation | { error: string };
export type ImportCorrection = { permissionId: string; text: string };
export type ImportResult =
  | { ok: true; corrections?: ImportCorrection[] }
  | { ok: false; errors: string[] };

export type Simulator = {
  config: Config;
  /** Пояс браузера, в котором вводятся и показываются моменты. */
  timeZone: string;
  /** Момент расчёта в формате datetime-local, локальное настенное время. */
  evaluationTime: string;
  setEvaluationTime: (value: string) => void;
  checkAccess: (userId: string, serviceId: string) => AccessCheckResult;
  /** Связанные разрешения пары с состояниями на момент расчёта. */
  explainAccess: (userId: string, serviceId: string) => ExplanationCheckResult;
  grantPermission: (
    subject: Subject,
    serviceId: string,
    startsAt?: string,
    expiresAt?: string,
  ) => GrantResult;
  /** Отзывает временное разрешение моментом из поля отзыва (пустое — момент расчёта). */
  revokePermission: (permissionId: string, revokedAtLocal: string) => RevokeResult;
  /** Снимает ровно одно разрешение по идентификатору, остальные источники не трогает. */
  removePermission: (permissionId: string) => void;
  /** Текст файла экспорта для текущей конфигурации. */
  exportJson: () => string;
  /** Проверяет файл целиком. При ошибке конфигурация не меняется, при успехе заменяется и сохраняется. */
  importJson: (text: string) => ImportResult;
};

const grantInvalidMoment = (reason: ParseReason): GrantResult => {
  switch (reason) {
    case "nonexistent":
      return { kind: "invalid", message: "Такого времени не существует" };
    case "ambiguous":
      return { kind: "invalid", message: "Это время неоднозначно" };
    default:
      return { kind: "invalid", message: "Укажите корректное время" };
  }
};

const revokeInvalidMoment = (reason: ParseReason): RevokeResult => {
  switch (reason) {
    case "nonexistent":
      return { kind: "invalid", message: "Такого времени не существует" };
    case "ambiguous":
      return { kind: "invalid", message: "Это время неоднозначно" };
    default:
      return { kind: "invalid", message: "Укажите момент расчёта" };
  }
};

const parseRevokeMoment = (
  value: string,
  evaluationTime: string,
  timeZone: string,
): { ok: true; instant: Date } | { ok: false; result: RevokeResult } => {
  const parsed =
    value === ""
      ? parseLocalDateTime(evaluationTime, timeZone)
      : parseLocalDateTime(value, timeZone);
  if (!parsed.ok) {
    return { ok: false, result: revokeInvalidMoment(parsed.reason) };
  }
  return { ok: true, instant: parsed.instant };
};

const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const parseEvaluationMoment = (
  evaluationTime: string,
  timeZone: string,
): { ok: true; instant: Date } | { ok: false; error: string } => {
  const parsed = parseLocalDateTime(evaluationTime, timeZone);
  if (parsed.ok) {
    return { ok: true, instant: parsed.instant };
  }
  switch (parsed.reason) {
    case "nonexistent":
      return { ok: false, error: "Такого времени не существует" };
    case "ambiguous":
      return { ok: false, error: "Это время неоднозначно" };
    default:
      return { ok: false, error: "Укажите момент расчёта" };
  }
};

const recipientName = (config: Config, permission: Permission): string => {
  const { subject } = permission;
  if (subject.type === "user") {
    return config.users.find(({ id }) => id === subject.id)?.name ?? subject.id;
  }
  const group = config.groups.find(({ id }) => id === subject.id)?.name ?? subject.id;
  return `Группа «${group}»`;
};

/** Готовый текст поправки: имя получателя, сервис и момент отзыва в поясе приложения. */
const describeImportCorrection = (
  config: Config,
  permission: Permission,
  timeZone: string,
): string => {
  const service =
    config.services.find(({ id }) => id === permission.serviceId)?.name ?? permission.serviceId;
  return `${recipientName(config, permission)}: «${service}», отзыв ${formatRevokedTerm(permission, timeZone)}`;
};

// Слой приложения единственный отдаёт компонентам конфигурацию и результат расчёта и единственный
// обращается к хранилищу браузера. Момент расчёта берётся здесь, модуль расчёта часы не читает.
export const useSimulator = (timeZone: string = browserTimeZone()): Simulator => {
  const [config, setConfig] = useState<Config>(() => loadConfig(window.localStorage));
  const [evaluationTime, setEvaluationTime] = useState(() =>
    formatLocalDateTime(new Date(), timeZone),
  );

  const replace = (next: Config): void => {
    setConfig(next);
    saveConfig(window.localStorage, next);
  };

  const checkAccess = (userId: string, serviceId: string): AccessCheckResult => {
    const parsed = parseEvaluationMoment(evaluationTime, timeZone);
    if (!parsed.ok) {
      return { error: parsed.error };
    }
    return calculateAccess(config, { userId, serviceId, at: parsed.instant });
  };

  const explainAccess = (userId: string, serviceId: string): ExplanationCheckResult => {
    const parsed = parseEvaluationMoment(evaluationTime, timeZone);
    if (!parsed.ok) {
      return { error: parsed.error };
    }
    return explainAccessInDomain(config, { userId, serviceId, at: parsed.instant });
  };

  const grantPermission = (
    subject: Subject,
    serviceId: string,
    startsAt = "",
    expiresAt = "",
  ): GrantResult => {
    if ((startsAt === "") !== (expiresAt === "")) {
      return { kind: "invalid", message: "Заполните обе границы или оставьте обе пустыми" };
    }
    let interval: PermissionInterval = {};
    if (startsAt !== "") {
      const from = parseLocalDateTime(startsAt, timeZone);
      if (!from.ok) {
        return grantInvalidMoment(from.reason);
      }
      const until = parseLocalDateTime(expiresAt, timeZone);
      if (!until.ok) {
        return grantInvalidMoment(until.reason);
      }
      if (from.instant.getTime() >= until.instant.getTime()) {
        return { kind: "invalid", message: "Начало должно быть раньше окончания" };
      }
      interval = {
        validFrom: from.instant.toISOString(),
        validUntil: until.instant.toISOString(),
      };
    }

    const next = addPermission(config, subject, serviceId, interval);
    if (next === config) {
      return { kind: "exists" };
    }
    replace(next);
    return { kind: "granted" };
  };

  const revokePermission = (permissionId: string, revokedAtLocal: string): RevokeResult => {
    const permission = config.permissions.find(({ id }) => id === permissionId);
    if (permission === undefined) {
      return { kind: "not-found", message: "Разрешение не найдено" };
    }
    if (permission.validFrom === undefined || permission.validUntil === undefined) {
      return { kind: "invalid", message: "Отозвать можно только временное разрешение" };
    }
    if (permission.revokedAt !== undefined) {
      return { kind: "already-revoked" };
    }
    const parsed = parseRevokeMoment(revokedAtLocal, evaluationTime, timeZone);
    if (!parsed.ok) {
      return parsed.result;
    }
    const next = applyRevoke(config, permissionId, parsed.instant.toISOString());
    if (next === config) {
      return { kind: "already-revoked" };
    }
    replace(next);
    return { kind: "revoked" };
  };

  return {
    config,
    timeZone,
    evaluationTime,
    setEvaluationTime,
    checkAccess,
    explainAccess,
    grantPermission,
    revokePermission,
    removePermission: (permissionId) => replace(removePermission(config, permissionId)),
    exportJson: () => exportConfig(config),
    importJson: (text) => {
      const result = parseConfigFile(text);
      if (!result.ok) {
        return result;
      }
      const merged = resolveImportConflicts(config, result.config);
      replace(merged.config);
      const corrections: ImportCorrection[] = [];
      for (const { permissionId } of merged.corrections) {
        const permission = merged.config.permissions.find(({ id }) => id === permissionId);
        if (permission !== undefined) {
          corrections.push({
            permissionId,
            text: describeImportCorrection(merged.config, permission, timeZone),
          });
        }
      }
      return corrections.length > 0 ? { ok: true, corrections } : { ok: true };
    },
  };
};
