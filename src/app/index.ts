import { useState } from "react";
import { calculateAccess } from "../domain/access";
import type { AccessResult } from "../domain/access";
import type { Config, Subject } from "../domain/model";
import { exportConfig, parseConfigFile } from "./config-file";
import { addPermission, removePermission } from "./permissions";
import type { PermissionInterval } from "./permissions";
import { loadConfig, saveConfig } from "./storage";
import { formatLocalDateTime, parseLocalDateTime } from "./time";
import type { ParseReason } from "./time";

export { filterUsersByGroup, resolveSelectedUser } from "./group-filter";
export { formatPermissionTerm } from "./term";

export type { AccessResult, AccessSource } from "../domain/access";
export type { Config, Group, Permission, Service, Subject, User } from "../domain/model";

export type GrantResult =
  | { kind: "granted" }
  | { kind: "exists" }
  | { kind: "invalid"; message: string };
export type AccessCheckResult = AccessResult | { error: string };
export type ImportResult = { ok: true } | { ok: false; errors: string[] };

export type Simulator = {
  config: Config;
  /** Пояс браузера, в котором вводятся и показываются моменты. */
  timeZone: string;
  /** Момент расчёта в формате datetime-local, локальное настенное время. */
  evaluationTime: string;
  setEvaluationTime: (value: string) => void;
  checkAccess: (userId: string, serviceId: string) => AccessCheckResult;
  grantPermission: (
    subject: Subject,
    serviceId: string,
    startsAt?: string,
    expiresAt?: string,
  ) => GrantResult;
  revokePermission: (permissionId: string) => void;
  /** Текст файла экспорта для текущей конфигурации. */
  exportJson: () => string;
  /** Проверяет файл целиком. При ошибке конфигурация не меняется, при успехе заменяется и сохраняется. */
  importJson: (text: string) => ImportResult;
};

const invalidMoment = (reason: ParseReason): GrantResult => {
  switch (reason) {
    case "nonexistent":
      return { kind: "invalid", message: "Такого времени не существует" };
    case "ambiguous":
      return { kind: "invalid", message: "Это время неоднозначно" };
    default:
      return { kind: "invalid", message: "Укажите корректное время" };
  }
};

const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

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
    const parsed = parseLocalDateTime(evaluationTime, timeZone);
    if (!parsed.ok) {
      switch (parsed.reason) {
        case "nonexistent":
          return { error: "Такого времени не существует" };
        case "ambiguous":
          return { error: "Это время неоднозначно" };
        default:
          return { error: "Укажите момент расчёта" };
      }
    }
    return calculateAccess(config, { userId, serviceId, at: parsed.instant });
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
        return invalidMoment(from.reason);
      }
      const until = parseLocalDateTime(expiresAt, timeZone);
      if (!until.ok) {
        return invalidMoment(until.reason);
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

  return {
    config,
    timeZone,
    evaluationTime,
    setEvaluationTime,
    checkAccess,
    grantPermission,
    revokePermission: (permissionId) => replace(removePermission(config, permissionId)),
    exportJson: () => exportConfig(config),
    importJson: (text) => {
      const result = parseConfigFile(text);
      if (!result.ok) {
        return result;
      }
      replace(result.config);
      return { ok: true };
    },
  };
};
