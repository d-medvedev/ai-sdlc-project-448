import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSimulator } from "./index";
import { seedConfig } from "./seed";

afterEach(() => {
  vi.useRealTimers();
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
