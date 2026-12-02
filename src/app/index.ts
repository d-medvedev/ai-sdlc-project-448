import { useRef, useState } from "react";
import { calculateAccess, explainAccess as explainAccessInDomain } from "../domain/access";
import type { AccessExplanation, AccessResult } from "../domain/access";
import type { Config, Permission, Subject } from "../domain/model";
import { exportConfig, parseConfigFile } from "./config-file";
import { resolveImportConflicts } from "./import-conflicts";
import type { ImportConflictResult } from "./import-conflicts";
import { diffImport } from "./import-preview";
import type {
  EntityChange,
  ImportDiff,
  PreviewEntitySummary,
  PreviewPermission,
  PreviewPermissionKind,
} from "./import-preview";
import { addPermission, applyRevoke, removePermission } from "./permissions";
import type { PermissionInterval } from "./permissions";
import { loadConfig, saveConfig } from "./storage";
import { formatRevokedTerm } from "./term";
import { formatLocalDateTime, parseLocalDateTime } from "./time";
import type { ParseReason } from "./time";

export { filterUsersByGroup, resolveSelectedUser } from "./group-filter";
export { formatPermissionTerm, formatRevokedTerm } from "./term";
export { applyRevoke, addPermission, removePermission } from "./permissions";
export { diffImport, samePermissionContent } from "./import-preview";

export type {
  AccessExplanation,
  AccessResult,
  AccessSource,
  ExplanationItem,
  PermissionState,
} from "../domain/access";
export type { Config, Group, Permission, Service, Subject, User } from "../domain/model";
export type {
  EntityChange,
  ImportDiff,
  PreviewEntitySummary,
  PreviewPermission,
  PreviewPermissionKind,
} from "./import-preview";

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

export type ImportSelection = {
  /** Монотонно растущий токен выбора файла. */
  generation: number;
  /** Ревизия конфигурации в момент выбора файла. */
  revision: string;
};

export type ImportState =
  | { kind: "idle" }
  | { kind: "error"; errors: string[] }
  | { kind: "preview"; selection: ImportSelection; incoming: Config }
  | { kind: "confirmed"; corrections: ImportCorrection[] };

export type PrepareImportResult =
  | { kind: "prepared" }
  | { kind: "ignored" }
  | { kind: "error"; errors: string[] };

export type ConfirmImportResult =
  | { kind: "applied"; corrections: ImportCorrection[] }
  | { kind: "stale" };

export type PreviewRow = {
  kind: PreviewPermissionKind;
  permissionId: string;
  text: string;
};

export type PreviewSummaryRow = {
  kind: PreviewEntitySummary["kind"];
  text: string;
};

export type ImportPreview = ImportDiff & {
  /** Готовые тексты строк разрешений. */
  rows: PreviewRow[];
  /** Готовые тексты сводок пользователей, групп и сервисов. */
  entitySummaries: PreviewSummaryRow[];
  isEmpty: boolean;
  /** Ревизия текущего рендера вместе с поколением выбора. */
  revision: string;
  /** С момента выбора файла конфигурация изменялась. */
  currentChanged: boolean;
};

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
  /** Растёт при любом изменении конфигурации; служит признаком устаревания. */
  configRevision: number;
  importState: ImportState;
  /** Актуальный предпросмотр или `null`, если ожидающего файла нет. */
  importPreview: ImportPreview | null;
  /** Начинает выбор файла: новое поколение, снимок ревизии, очистка прежнего результата. */
  beginImportSelection: () => ImportSelection;
  /** Проверяет файл и готовит предпросмотр, не меняя конфигурацию. */
  prepareImport: (selection: ImportSelection, text: string) => PrepareImportResult;
  /** Применяет пересчитанный результат, если ревизия показанного предпросмотра актуальна. */
  confirmImport: (expectedRevision: string) => ConfirmImportResult;
  /** Отбрасывает ожидающий файл, не откатывая самостоятельные действия пользователя. */
  cancelImport: () => void;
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

const serviceName = (config: Config, permission: Permission): string =>
  config.services.find(({ id }) => id === permission.serviceId)?.name ?? permission.serviceId;

const permissionCaption = (config: Config, permission: Permission): string =>
  `${recipientName(config, permission)}: «${serviceName(config, permission)}»`;

/** Готовый текст поправки: имя получателя, сервис и момент отзыва в поясе приложения. */
const describeImportCorrection = (
  config: Config,
  permission: Permission,
  timeZone: string,
): string =>
  `${permissionCaption(config, permission)}, отзыв ${formatRevokedTerm(permission, timeZone)}`;

const canonical = (value: string | undefined): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : value;
};

const changedFields = (previous: Permission, next: Permission): string[] => {
  const fields: string[] = [];
  if (previous.subject.type !== next.subject.type || previous.subject.id !== next.subject.id) {
    fields.push("получатель");
  }
  if (previous.serviceId !== next.serviceId) {
    fields.push("сервис");
  }
  if (
    canonical(previous.validFrom) !== canonical(next.validFrom) ||
    canonical(previous.validUntil) !== canonical(next.validUntil)
  ) {
    fields.push("интервал");
  }
  if (canonical(previous.revokedAt) !== canonical(next.revokedAt)) {
    fields.push("отзыв");
  }
  return fields;
};

const describePreviewPermission = (
  row: PreviewPermission,
  current: Config,
  target: Config,
  timeZone: string,
): string => {
  switch (row.kind) {
    case "added":
      return `Добавится: ${permissionCaption(target, row.permission)}`;
    case "removed":
      return `Исчезнет: ${permissionCaption(current, row.permission)}`;
    case "changed": {
      const previous = row.previous ?? row.permission;
      const fields = changedFields(previous, row.permission);
      return `Изменится: ${permissionCaption(target, row.permission)} — ${fields.join(", ")}`;
    }
    case "kept":
      return `Сохранён отзыв: ${permissionCaption(target, row.permission)}, ${formatRevokedTerm(row.permission, timeZone)}`;
  }
};

const entityCaption = (change: EntityChange, kind: PreviewEntitySummary["kind"]): string => {
  const name = change.afterName ?? change.beforeName;
  if (
    change.beforeName !== undefined &&
    change.afterName !== undefined &&
    change.beforeName !== change.afterName
  ) {
    return `${change.beforeName} → ${change.afterName}`;
  }
  if (
    kind === "users" &&
    change.beforeGroupIds !== undefined &&
    change.afterGroupIds !== undefined &&
    change.beforeName === change.afterName
  ) {
    return `${name ?? change.id} (состав групп)`;
  }
  return name ?? change.id;
};

const ENTITY_LABEL: Record<PreviewEntitySummary["kind"], string> = {
  users: "Пользователи",
  groups: "Группы",
  services: "Сервисы",
};

const describeEntitySummary = (summary: PreviewEntitySummary): string => {
  const parts: string[] = [];
  if (summary.added.length > 0) {
    parts.push(
      `добавлено — ${summary.added.map((change) => entityCaption(change, summary.kind)).join(", ")}`,
    );
  }
  if (summary.removed.length > 0) {
    parts.push(
      `удалено — ${summary.removed.map((change) => entityCaption(change, summary.kind)).join(", ")}`,
    );
  }
  if (summary.changed.length > 0) {
    parts.push(
      `изменено — ${summary.changed.map((change) => entityCaption(change, summary.kind)).join(", ")}`,
    );
  }
  return `${ENTITY_LABEL[summary.kind]}: ${parts.join("; ")}`;
};

const correctionsOf = (merged: ImportConflictResult, timeZone: string): ImportCorrection[] => {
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
  return corrections;
};

const buildImportPreview = (
  config: Config,
  incoming: Config,
  timeZone: string,
  selection: ImportSelection,
  revision: number,
): ImportPreview => {
  const merged = resolveImportConflicts(config, incoming);
  const diff = diffImport(config, incoming, merged);
  const rows: PreviewRow[] = diff.permissions.map((row) => ({
    kind: row.kind,
    permissionId: row.permissionId,
    text: describePreviewPermission(row, config, merged.config, timeZone),
  }));
  const entitySummaries: PreviewSummaryRow[] = diff.entities.map((summary) => ({
    kind: summary.kind,
    text: describeEntitySummary(summary),
  }));
  return {
    ...diff,
    rows,
    entitySummaries,
    isEmpty: diff.permissions.length === 0 && diff.entities.length === 0,
    revision: `${revision}:${selection.generation}`,
    currentChanged: selection.revision !== String(revision),
  };
};

// Слой приложения единственный отдаёт компонентам конфигурацию и результат расчёта и единственный
// обращается к хранилищу браузера. Момент расчёта берётся здесь, модуль расчёта часы не читает.
export const useSimulator = (timeZone: string = browserTimeZone()): Simulator => {
  const [config, setConfig] = useState<Config>(() => loadConfig(window.localStorage));
  const [evaluationTime, setEvaluationTime] = useState(() =>
    formatLocalDateTime(new Date(), timeZone),
  );
  const [importState, setImportState] = useState<ImportState>({ kind: "idle" });
  const [configRevision, setConfigRevision] = useState(0);
  const generationRef = useRef(0);
  const revisionRef = useRef(0);

  const replace = (next: Config): void => {
    revisionRef.current += 1;
    setConfigRevision(revisionRef.current);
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

  const beginImportSelection = (): ImportSelection => {
    generationRef.current += 1;
    setImportState({ kind: "idle" });
    return { generation: generationRef.current, revision: String(revisionRef.current) };
  };

  const prepareImport = (selection: ImportSelection, text: string): PrepareImportResult => {
    if (selection.generation !== generationRef.current) {
      return { kind: "ignored" };
    }
    const result = parseConfigFile(text);
    if (!result.ok) {
      setImportState({ kind: "error", errors: result.errors });
      return { kind: "error", errors: result.errors };
    }
    setImportState({ kind: "preview", selection, incoming: result.config });
    return { kind: "prepared" };
  };

  const confirmImport = (expectedRevision: string): ConfirmImportResult => {
    if (importState.kind !== "preview") {
      return { kind: "stale" };
    }
    const revision = revisionRef.current;
    if (expectedRevision !== `${revision}:${importState.selection.generation}`) {
      return { kind: "stale" };
    }
    const merged = resolveImportConflicts(config, importState.incoming);
    const corrections = correctionsOf(merged, timeZone);
    replace(merged.config);
    setImportState({ kind: "confirmed", corrections });
    return { kind: "applied", corrections };
  };

  const cancelImport = (): void => {
    generationRef.current += 1;
    setImportState({ kind: "idle" });
  };

  const importPreview =
    importState.kind === "preview"
      ? buildImportPreview(
          config,
          importState.incoming,
          timeZone,
          importState.selection,
          configRevision,
        )
      : null;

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
    configRevision,
    importState,
    importPreview,
    beginImportSelection,
    prepareImport,
    confirmImport,
    cancelImport,
  };
};
