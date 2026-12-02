import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSimulator } from "./index";
import type {
  AccessExplanation,
  ExplanationCheckResult,
  ExplanationItem,
  PermissionState,
} from "./index";
import { exportConfig } from "./config-file";
import { seedConfig } from "./seed";
import { STORAGE_KEY } from "./storage";

const asExplanation = (result: ExplanationCheckResult): AccessExplanation | null =>
  "error" in result ? null : result;

const statusesOf = (items: ExplanationItem[]): PermissionState[] =>
  items.map((item) => item.status);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("состояние момента расчёта", () => {
  it("инициализирует evaluation-time текущим локальным временем", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T07:17:42.000Z"));

    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    expect(result.current.evaluationTime).toBe("2026-11-29T10:17");
  });

  it("отдаёт момент расчёта в поле и не сбрасывает его при выдаче разрешения", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    act(() => result.current.setEvaluationTime("2026-12-01T10:00"));

    act(() => {
      result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "2026-12-01T09:00",
        "2026-12-01T18:00",
      );
    });

    expect(result.current.evaluationTime).toBe("2026-12-01T10:00");
  });
});

describe("расчёт на выбранный момент", () => {
  it("возвращает ошибку для пустого момента", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    act(() => result.current.setEvaluationTime(""));

    expect(result.current.checkAccess("anna", "ledger")).toEqual({
      error: "Укажите момент расчёта",
    });
  });

  it("возвращает ошибку для неверной формы момента", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    act(() => result.current.setEvaluationTime("not-a-date"));

    expect(result.current.checkAccess("anna", "ledger")).toEqual({
      error: "Укажите момент расчёта",
    });
  });

  it("возвращает ошибку для несуществующего местного времени", () => {
    const { result } = renderHook(() => useSimulator("Europe/Berlin"));
    act(() => result.current.setEvaluationTime("2026-03-29T02:30"));

    expect(result.current.checkAccess("anna", "ledger")).toEqual({
      error: "Такого времени не существует",
    });
  });

  it("возвращает ошибку для неоднозначного местного времени", () => {
    const { result } = renderHook(() => useSimulator("Europe/Berlin"));
    act(() => result.current.setEvaluationTime("2026-10-25T02:30"));

    expect(result.current.checkAccess("anna", "ledger")).toEqual({
      error: "Это время неоднозначно",
    });
  });

  it("возвращает результат расчёта для корректного момента", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    act(() => result.current.setEvaluationTime("2026-12-01T10:00"));

    expect(result.current.checkAccess("anna", "ledger")).toEqual({
      granted: true,
      sources: [
        { kind: "direct", permissionId: "p1" },
        { kind: "group", permissionId: "p2", groupId: "accounting" },
      ],
    });
  });
});

describe("выдача разрешения с интервалом", () => {
  it("возвращает invalid, когда заполнена одна граница", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    expect(
      result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "2026-12-01T09:00",
        "",
      ),
    ).toEqual({
      kind: "invalid",
      message: "Заполните обе границы или оставьте обе пустыми",
    });
    expect(result.current.config).toEqual(seedConfig);
  });

  it("возвращает invalid, когда начало не раньше окончания", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    expect(
      result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "2026-12-01T09:00",
        "2026-12-01T09:00",
      ),
    ).toEqual({ kind: "invalid", message: "Начало должно быть раньше окончания" });
    expect(result.current.config).toEqual(seedConfig);
  });

  it("возвращает invalid для времени в пропущенном часе", () => {
    const { result } = renderHook(() => useSimulator("Europe/Berlin"));

    expect(
      result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "2026-03-29T02:30",
        "2026-03-29T12:00",
      ),
    ).toEqual({ kind: "invalid", message: "Такого времени не существует" });
    expect(result.current.config).toEqual(seedConfig);
  });

  it("выдаёт временное разрешение и сохраняет моменты в UTC", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    let grantResult: unknown;
    act(() => {
      grantResult = result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "2026-12-01T09:00",
        "2026-12-01T18:00",
      );
    });

    expect(grantResult).toEqual({ kind: "granted" });
    expect(result.current.config.permissions.at(-1)).toMatchObject({
      subject: { type: "user", id: "vera" },
      serviceId: "ledger",
      validFrom: "2026-12-01T06:00:00.000Z",
      validUntil: "2026-12-01T15:00:00.000Z",
    });
  });

  it("сообщает о повторе идентичного временного разрешения", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const grant = () =>
      result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "2026-12-01T09:00",
        "2026-12-01T18:00",
      );

    act(() => {
      grant();
    });
    const permissions = result.current.config.permissions.length;
    let repeat: unknown;
    act(() => {
      repeat = grant();
    });

    expect(repeat).toEqual({ kind: "exists" });
    expect(result.current.config.permissions).toHaveLength(permissions);
  });

  it("оставляет постоянное разрешение при пустых границах", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    act(() => {
      result.current.grantPermission({ type: "user", id: "vera" }, "ledger", "", "");
    });

    expect(result.current.config.permissions.at(-1)).toEqual({
      id: expect.any(String),
      subject: { type: "user", id: "vera" },
      serviceId: "ledger",
    });
  });
});

describe("отзыв временного разрешения", () => {
  const grantTemporary = (result: { current: ReturnType<typeof useSimulator> }) => {
    act(() => {
      result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "2026-12-01T09:00",
        "2026-12-01T18:00",
      );
    });
    const permissionId = result.current.config.permissions.at(-1)?.id;
    return permissionId ?? "";
  };

  it("отзывает пустым полем моментом из evaluation-time", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    act(() => result.current.setEvaluationTime("2026-03-01T09:00"));
    const permissionId = grantTemporary(result);

    let revokeResult: unknown;
    act(() => {
      revokeResult = result.current.revokePermission(permissionId, "");
    });

    expect(revokeResult).toEqual({ kind: "revoked" });
    const permission = result.current.config.permissions.find(({ id }) => id === permissionId);
    expect(permission?.revokedAt).toBe("2026-03-01T06:00:00.000Z");
  });

  it("отзывает моментом из заполненного поля отзыва", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const permissionId = grantTemporary(result);

    act(() => {
      result.current.revokePermission(permissionId, "2026-03-01T10:00");
    });

    const permission = result.current.config.permissions.find(({ id }) => id === permissionId);
    expect(permission?.revokedAt).toBe("2026-03-01T07:00:00.000Z");
  });

  it("повторный отзыв возвращает already-revoked и не перезаписывает момент", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const permissionId = grantTemporary(result);
    act(() => {
      result.current.revokePermission(permissionId, "2026-03-01T10:00");
    });
    const first = result.current.config.permissions.find(
      ({ id }) => id === permissionId,
    )?.revokedAt;

    let repeatValid: unknown;
    let repeatInvalid: unknown;
    act(() => {
      repeatValid = result.current.revokePermission(permissionId, "2026-03-01T12:00");
    });
    act(() => {
      repeatInvalid = result.current.revokePermission(permissionId, "not-a-date");
    });

    expect(repeatValid).toEqual({ kind: "already-revoked" });
    expect(repeatInvalid).toEqual({ kind: "already-revoked" });
    expect(result.current.config.permissions.find(({ id }) => id === permissionId)?.revokedAt).toBe(
      first,
    );
  });

  it("пустое поле при пустом evaluation-time возвращает ошибку момента", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const permissionId = grantTemporary(result);
    act(() => result.current.setEvaluationTime(""));
    const before = result.current.config;

    let revokeResult: unknown;
    act(() => {
      revokeResult = result.current.revokePermission(permissionId, "");
    });

    expect(revokeResult).toEqual({ kind: "invalid", message: "Укажите момент расчёта" });
    expect(result.current.config).toEqual(before);
  });

  it("сообщает о несуществующем и неоднозначном местном времени поля отзыва", () => {
    const { result } = renderHook(() => useSimulator("Europe/Berlin"));
    const permissionId = grantTemporary(result);

    let nonexistent: unknown;
    let ambiguous: unknown;
    act(() => {
      nonexistent = result.current.revokePermission(permissionId, "2026-03-29T02:30");
    });
    act(() => {
      ambiguous = result.current.revokePermission(permissionId, "2026-10-25T02:30");
    });

    expect(nonexistent).toEqual({ kind: "invalid", message: "Такого времени не существует" });
    expect(ambiguous).toEqual({ kind: "invalid", message: "Это время неоднозначно" });
  });

  it("отказывает, когда разрешение не найдено", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const before = result.current.config;

    let revokeResult: unknown;
    act(() => {
      revokeResult = result.current.revokePermission("missing", "");
    });

    expect(revokeResult).toEqual({ kind: "not-found", message: "Разрешение не найдено" });
    expect(result.current.config).toEqual(before);
  });

  it("отказывает постоянному разрешению", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const before = result.current.config;

    let revokeResult: unknown;
    act(() => {
      revokeResult = result.current.revokePermission("p1", "2026-03-01T10:00");
    });

    expect(revokeResult).toEqual({
      kind: "invalid",
      message: "Отозвать можно только временное разрешение",
    });
    expect(result.current.config).toEqual(before);
  });

  it("не разбирает момент, если разрешение уже отозвано", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const permissionId = grantTemporary(result);
    act(() => {
      result.current.revokePermission(permissionId, "2026-03-01T10:00");
    });

    let revokeResult: unknown;
    act(() => {
      revokeResult = result.current.revokePermission(permissionId, "");
    });

    expect(revokeResult).toEqual({ kind: "already-revoked" });
  });

  it("при выдаче возвращает прежнее сообщение о неверной форме даты, а не текст про момент расчёта", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    expect(
      result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "not-a-date",
        "2026-12-01T18:00",
      ),
    ).toEqual({ kind: "invalid", message: "Укажите корректное время" });
    expect(result.current.config).toEqual(seedConfig);
  });

  it("при выдаче сохраняет прежние сообщения для несуществующего и неоднозначного времени", () => {
    const { result } = renderHook(() => useSimulator("Europe/Berlin"));

    expect(
      result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "2026-03-29T02:30",
        "2026-03-29T12:00",
      ),
    ).toEqual({ kind: "invalid", message: "Такого времени не существует" });
    expect(
      result.current.grantPermission(
        { type: "user", id: "vera" },
        "ledger",
        "2026-10-25T02:30",
        "2026-10-25T12:00",
      ),
    ).toEqual({ kind: "invalid", message: "Это время неоднозначно" });
  });

  it("при отзыве неверная форма поля сообщает про момент расчёта и не трогает конфигурацию", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const permissionId = grantTemporary(result);
    const before = result.current.config;

    expect(result.current.revokePermission(permissionId, "not-a-date")).toEqual({
      kind: "invalid",
      message: "Укажите момент расчёта",
    });
    expect(result.current.config).toEqual(before);

    act(() => {
      result.current.revokePermission(permissionId, "2026-03-01T10:00");
    });
    expect(result.current.revokePermission(permissionId, "another-bad-value")).toEqual({
      kind: "already-revoked",
    });
  });
});

describe("объяснение доступа из хука", () => {
  it("возвращает ошибки момента с сообщениями расчёта", () => {
    const empty = renderHook(() => useSimulator("Europe/Moscow"));
    act(() => empty.result.current.setEvaluationTime(""));
    expect(empty.result.current.explainAccess("anna", "ledger")).toEqual({
      error: "Укажите момент расчёта",
    });

    const nonexistent = renderHook(() => useSimulator("Europe/Berlin"));
    act(() => nonexistent.result.current.setEvaluationTime("2026-03-29T02:30"));
    expect(nonexistent.result.current.explainAccess("anna", "ledger")).toEqual({
      error: "Такого времени не существует",
    });

    const ambiguous = renderHook(() => useSimulator("Europe/Berlin"));
    act(() => ambiguous.result.current.setEvaluationTime("2026-10-25T02:30"));
    expect(ambiguous.result.current.explainAccess("anna", "ledger")).toEqual({
      error: "Это время неоднозначно",
    });
  });

  it("возвращает строки объяснения и меняет состояния вместе с моментом", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    act(() => {
      result.current.grantPermission(
        { type: "user", id: "anna" },
        "repository",
        "2026-12-01T09:00",
        "2026-12-01T18:00",
      );
    });
    const permissionId = result.current.config.permissions.at(-1)?.id ?? "";

    act(() => result.current.setEvaluationTime("2026-12-01T10:00"));
    const inside = asExplanation(result.current.explainAccess("anna", "repository"));
    expect(inside?.items).toEqual([{ kind: "direct", permissionId, status: "active" }]);
    expect(statusesOf(inside?.items ?? [])).toEqual(["active"]);

    act(() => result.current.setEvaluationTime("2026-12-01T20:00"));
    expect(asExplanation(result.current.explainAccess("anna", "repository"))?.items).toEqual([
      { kind: "direct", permissionId, status: "expired" },
    ]);

    act(() => result.current.setEvaluationTime("2026-12-01T03:00"));
    expect(asExplanation(result.current.explainAccess("anna", "repository"))?.items).toEqual([
      { kind: "direct", permissionId, status: "pending" },
    ]);
  });

  it("отдаёт объяснение учебной пары с прямым и групповым разрешениями", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    act(() => result.current.setEvaluationTime("2026-12-01T10:00"));

    expect(result.current.explainAccess("anna", "ledger")).toEqual({
      items: [
        { kind: "direct", permissionId: "p1", status: "active" },
        { kind: "group", permissionId: "p2", groupId: "accounting", status: "active" },
      ],
    });
  });
});

describe("импорт конфигурации", () => {
  const revokedCurrent = {
    ...seedConfig,
    permissions: [
      {
        id: "p7",
        subject: { type: "user" as const, id: "anna" as const },
        serviceId: "repository",
        validFrom: "2026-12-02T06:00:00.000Z",
        validUntil: "2026-12-02T15:00:00.000Z",
        revokedAt: "2026-12-02T09:00:00.000Z",
      },
      ...seedConfig.permissions,
    ],
  };

  const fileWithoutRevoke = {
    ...seedConfig,
    permissions: [
      {
        id: "p9",
        subject: { type: "user" as const, id: "anna" as const },
        serviceId: "repository",
        validFrom: "2026-12-02T06:00:00.000Z",
        validUntil: "2026-12-02T15:00:00.000Z",
      },
      ...seedConfig.permissions,
    ],
  };

  it("не меняет конфигурацию и хранилище при ошибке разбора", () => {
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const before = result.current.config;
    const broken = JSON.parse(exportConfig(seedConfig));
    broken.permissions[0].serviceId = "vault";

    let importResult: unknown;
    act(() => {
      importResult = result.current.importJson(JSON.stringify(broken));
    });

    expect(importResult).toEqual({
      ok: false,
      errors: ["permissions[0]: нет сервиса «vault»"],
    });
    expect(result.current.config).toBe(before);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("не применяет поправки, если файл отвергнут из-за revokedAt у постоянного", () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokedCurrent));
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const before = result.current.config;
    const file = JSON.parse(exportConfig(seedConfig));
    file.permissions[0].revokedAt = "2026-12-02T10:00:00.000Z";

    let importResult: unknown;
    act(() => {
      importResult = result.current.importJson(JSON.stringify(file));
    });

    expect(importResult).toMatchObject({ ok: false });
    expect(result.current.config).toEqual(before);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(exportConfig(revokedCurrent));
  });

  it("не считает конфликт отзывов ошибкой файла", () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokedCurrent));
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    let importResult: unknown;
    act(() => {
      importResult = result.current.importJson(exportConfig(fileWithoutRevoke));
    });

    expect(importResult).toMatchObject({ ok: true });
  });
});

describe("успешный импорт без конфликтов", () => {
  it("заменяет конфигурацию, сохраняет её один раз и не возвращает поправки", () => {
    const imported = { ...seedConfig, permissions: [seedConfig.permissions[4]] };
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    let importResult: unknown;
    act(() => {
      importResult = result.current.importJson(exportConfig(imported));
    });

    expect(importResult).toEqual({ ok: true });
    expect(result.current.config).toEqual(imported);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledWith(STORAGE_KEY, exportConfig(imported));
    expect(localStorage.getItem(STORAGE_KEY)).toBe(exportConfig(imported));
  });
});

describe("импорт с сохранённым отзывом", () => {
  const annaRepository = (id: string, revokedAt?: string) => ({
    id,
    subject: { type: "user" as const, id: "anna" },
    serviceId: "repository",
    validFrom: "2026-12-02T06:00:00.000Z",
    validUntil: "2026-12-02T15:00:00.000Z",
    revokedAt,
  });

  const withPermission = (permission: ReturnType<typeof annaRepository>) => ({
    ...seedConfig,
    permissions: [permission],
  });

  it("возвращает готовый текст поправки и сохраняет скорректированную конфигурацию", () => {
    localStorage.setItem(
      STORAGE_KEY,
      exportConfig(withPermission(annaRepository("p7", "2026-12-02T09:00:00.000Z"))),
    );
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    let importResult: unknown;
    act(() => {
      importResult = result.current.importJson(exportConfig(withPermission(annaRepository("p9"))));
    });

    expect(importResult).toEqual({
      ok: true,
      corrections: [
        {
          permissionId: "p9",
          text: "Анна Белова: «Репозиторий», отзыв 02.12.2026, 12:00 UTC+03:00 (Europe/Moscow)",
        },
      ],
    });
    expect(result.current.config.permissions).toEqual([
      annaRepository("p9", "2026-12-02T09:00:00.000Z"),
    ]);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(exportConfig(result.current.config));
  });

  it("называет группу в тексте поправки", () => {
    const groupPermission = (id: string, revokedAt?: string) => ({
      id,
      subject: { type: "group" as const, id: "support" },
      serviceId: "mail",
      validFrom: "2026-12-02T06:00:00.000Z",
      validUntil: "2026-12-02T15:00:00.000Z",
      revokedAt,
    });
    const current = {
      ...seedConfig,
      permissions: [groupPermission("g1", "2026-12-02T09:00:00.000Z")],
    };
    const file = { ...seedConfig, permissions: [groupPermission("g9")] };
    localStorage.setItem(STORAGE_KEY, exportConfig(current));
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    let importResult: unknown;
    act(() => {
      importResult = result.current.importJson(exportConfig(file));
    });

    expect(importResult).toEqual({
      ok: true,
      corrections: [
        {
          permissionId: "g9",
          text: "Группа «Поддержка»: «Почта», отзыв 02.12.2026, 12:00 UTC+03:00 (Europe/Moscow)",
        },
      ],
    });
  });

  it("не возвращает поправку, если файл содержит более ранний отзыв", () => {
    localStorage.setItem(
      STORAGE_KEY,
      exportConfig(withPermission(annaRepository("p7", "2026-12-02T10:00:00.000Z"))),
    );
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));

    let importResult: unknown;
    act(() => {
      importResult = result.current.importJson(
        exportConfig(withPermission(annaRepository("p9", "2026-12-02T09:00:00.000Z"))),
      );
    });

    expect(importResult).toEqual({ ok: true });
    expect(result.current.config.permissions).toEqual([
      annaRepository("p9", "2026-12-02T09:00:00.000Z"),
    ]);
  });

  it("повторный импорт даёт те же данные, а более поздний отзыв не заменяет сохранённый", () => {
    localStorage.setItem(
      STORAGE_KEY,
      exportConfig(withPermission(annaRepository("p7", "2026-12-02T09:00:00.000Z"))),
    );
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    const snapshot = exportConfig(withPermission(annaRepository("p9")));

    let first: unknown;
    act(() => {
      first = result.current.importJson(snapshot);
    });
    const firstConfig = result.current.config;
    let second: unknown;
    act(() => {
      second = result.current.importJson(snapshot);
    });

    expect(second).toEqual(first);
    expect(result.current.config).toEqual(firstConfig);

    let later: unknown;
    act(() => {
      later = result.current.importJson(
        exportConfig(withPermission(annaRepository("p9", "2026-12-02T10:00:00.000Z"))),
      );
    });

    expect(later).toMatchObject({ ok: true });
    expect(result.current.config.permissions).toEqual([
      annaRepository("p9", "2026-12-02T09:00:00.000Z"),
    ]);
  });
});

describe("ошибка хранилища при импорте", () => {
  it("не отменяет импорт и не пробрасывает исключение", () => {
    const imported = { ...seedConfig, permissions: [seedConfig.permissions[4]] };
    const { result } = renderHook(() => useSimulator("Europe/Moscow"));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });

    let importResult: unknown;
    act(() => {
      importResult = result.current.importJson(exportConfig(imported));
    });

    expect(importResult).toEqual({ ok: true });
    expect(result.current.config).toEqual(imported);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});
