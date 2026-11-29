import { describe, expect, it } from "vitest";
import { calculateAccess } from "./access";
import type { Config } from "./model";

const config: Config = {
  users: [
    { id: "anna", name: "Анна Белова", groupIds: ["accounting", "support"] },
    { id: "boris", name: "Борис Каримов", groupIds: ["support"] },
    { id: "vera", name: "Вера Лисицына", groupIds: [] },
  ],
  groups: [
    { id: "accounting", name: "Бухгалтерия" },
    { id: "support", name: "Поддержка" },
  ],
  services: [
    { id: "ledger", name: "Учёт" },
    { id: "mail", name: "Почта" },
    { id: "vault", name: "Хранилище" },
  ],
  permissions: [
    { id: "p1", subject: { type: "user", id: "boris" }, serviceId: "ledger" },
    { id: "p2", subject: { type: "group", id: "accounting" }, serviceId: "ledger" },
    { id: "p3", subject: { type: "group", id: "support" }, serviceId: "mail" },
    { id: "p4", subject: { type: "user", id: "anna" }, serviceId: "mail" },
    {
      id: "p6",
      subject: { type: "user", id: "boris" },
      serviceId: "repository",
      validFrom: "2026-12-01T06:00:00.000Z",
      validUntil: "2026-12-01T15:00:00.000Z",
    },
    {
      id: "p7",
      subject: { type: "user", id: "boris" },
      serviceId: "ledger",
      validFrom: "2026-12-01T06:00:00.000Z",
      validUntil: "2026-12-01T15:00:00.000Z",
    },
    {
      id: "p9",
      subject: { type: "group", id: "accounting" },
      serviceId: "vault",
      validFrom: "2026-12-01T06:00:00.000Z",
      validUntil: "2026-12-01T15:00:00.000Z",
    },
  ],
};

const at = new Date("2026-10-06T12:00:00Z");

describe("calculateAccess", () => {
  it("даёт доступ по прямому разрешению", () => {
    const result = calculateAccess(config, { userId: "boris", serviceId: "ledger", at });

    expect(result.granted).toBe(true);
    expect(result.sources).toEqual([{ kind: "direct", permissionId: "p1" }]);
  });

  it("даёт доступ по разрешению группы", () => {
    const result = calculateAccess(config, { userId: "boris", serviceId: "mail", at });

    expect(result.granted).toBe(true);
    expect(result.sources).toEqual([{ kind: "group", permissionId: "p3", groupId: "support" }]);
  });

  it("называет прямой и групповой источники вместе", () => {
    const result = calculateAccess(config, { userId: "anna", serviceId: "mail", at });

    expect(result.granted).toBe(true);
    expect(result.sources).toEqual([
      { kind: "direct", permissionId: "p4" },
      { kind: "group", permissionId: "p3", groupId: "support" },
    ]);
  });

  it("называет источники нескольких групп", () => {
    const result = calculateAccess(config, { userId: "anna", serviceId: "ledger", at });

    expect(result.sources).toEqual([{ kind: "group", permissionId: "p2", groupId: "accounting" }]);
  });

  it("не даёт доступ без разрешений", () => {
    const result = calculateAccess(config, { userId: "vera", serviceId: "ledger", at });

    expect(result).toEqual({ granted: false, sources: [] });
  });

  it("не берёт разрешения чужих групп и других сервисов", () => {
    const result = calculateAccess(config, { userId: "boris", serviceId: "unknown", at });

    expect(result.granted).toBe(false);
  });

  it("принимает момент расчёта параметром и даёт тот же ответ в любое время", () => {
    const early = calculateAccess(config, {
      userId: "boris",
      serviceId: "ledger",
      at: new Date("2020-01-01T00:00:00Z"),
    });
    const late = calculateAccess(config, {
      userId: "boris",
      serviceId: "ledger",
      at: new Date("2040-01-01T00:00:00Z"),
    });

    expect(early).toEqual(late);
  });

  it("даёт постоянное разрешение при любом моменте, включая 1990 и 2100 год", () => {
    for (const moment of ["1990-01-01T00:00:00Z", "2100-12-31T23:59:00Z"]) {
      const result = calculateAccess(config, {
        userId: "boris",
        serviceId: "ledger",
        at: new Date(moment),
      });

      expect(result).toEqual({
        granted: true,
        sources: [{ kind: "direct", permissionId: "p1" }],
      });
    }
  });

  it("включает начало интервала разрешения", () => {
    const result = calculateAccess(config, {
      userId: "boris",
      serviceId: "repository",
      at: new Date("2026-12-01T06:00:00.000Z"),
    });

    expect(result).toEqual({
      granted: true,
      sources: [{ kind: "direct", permissionId: "p6" }],
    });
  });

  it("даёт доступ внутри интервала разрешения", () => {
    const result = calculateAccess(config, {
      userId: "boris",
      serviceId: "repository",
      at: new Date("2026-12-01T14:59:00.000Z"),
    });

    expect(result).toEqual({
      granted: true,
      sources: [{ kind: "direct", permissionId: "p6" }],
    });
  });

  it("не включает окончание интервала разрешения", () => {
    const result = calculateAccess(config, {
      userId: "boris",
      serviceId: "repository",
      at: new Date("2026-12-01T15:00:00.000Z"),
    });

    expect(result).toEqual({ granted: false, sources: [] });
  });

  it("до начала временного разрешения оставляет только постоянный источник", () => {
    const result = calculateAccess(config, {
      userId: "boris",
      serviceId: "ledger",
      at: new Date("2026-12-01T05:59:00.000Z"),
    });

    expect(result).toEqual({
      granted: true,
      sources: [{ kind: "direct", permissionId: "p1" }],
    });
  });

  it("после окончания временного разрешения оставляет только постоянный источник", () => {
    const result = calculateAccess(config, {
      userId: "boris",
      serviceId: "ledger",
      at: new Date("2026-12-01T15:00:00.000Z"),
    });

    expect(result).toEqual({
      granted: true,
      sources: [{ kind: "direct", permissionId: "p1" }],
    });
  });

  it("не даёт доступ, если кроме неактивного временного источника ничего нет", () => {
    const result = calculateAccess(config, {
      userId: "boris",
      serviceId: "repository",
      at: new Date("2026-12-01T05:00:00.000Z"),
    });

    expect(result).toEqual({ granted: false, sources: [] });
  });

  it("не даёт доступ пользователю без записи в конфигурации", () => {
    const result = calculateAccess(config, {
      userId: "nobody",
      serviceId: "ledger",
      at,
    });

    expect(result).toEqual({ granted: false, sources: [] });
  });

  it("даёт участнику временное разрешение группы внутри интервала", () => {
    const result = calculateAccess(config, {
      userId: "anna",
      serviceId: "vault",
      at: new Date("2026-12-01T10:00:00.000Z"),
    });

    expect(result).toEqual({
      granted: true,
      sources: [{ kind: "group", permissionId: "p9", groupId: "accounting" }],
    });
  });

  it("не даёт участнику временное разрешение группы после окончания интервала", () => {
    const result = calculateAccess(config, {
      userId: "anna",
      serviceId: "vault",
      at: new Date("2026-12-01T15:00:00.000Z"),
    });

    expect(result).toEqual({ granted: false, sources: [] });
  });
});

describe("неполный или некорректный интервал", () => {
  const onlyPermission = (permission: Config["permissions"][number]): Config => ({
    ...config,
    permissions: [permission],
  });

  it("не даёт доступ при одной только границе начала", () => {
    const result = calculateAccess(
      onlyPermission({
        id: "p10",
        subject: { type: "user", id: "vera" },
        serviceId: "vault",
        validFrom: "2026-12-01T06:00:00.000Z",
      }),
      { userId: "vera", serviceId: "vault", at: new Date("2026-12-01T10:00:00.000Z") },
    );

    expect(result).toEqual({ granted: false, sources: [] });
  });

  it("не даёт доступ при одной только границе окончания", () => {
    const result = calculateAccess(
      onlyPermission({
        id: "p11",
        subject: { type: "user", id: "vera" },
        serviceId: "vault",
        validUntil: "2026-12-01T15:00:00.000Z",
      }),
      { userId: "vera", serviceId: "vault", at: new Date("2026-12-01T10:00:00.000Z") },
    );

    expect(result).toEqual({ granted: false, sources: [] });
  });

  it("не даёт доступ при неразбираемой границе", () => {
    const result = calculateAccess(
      onlyPermission({
        id: "p12",
        subject: { type: "user", id: "vera" },
        serviceId: "vault",
        validFrom: "not-a-date",
        validUntil: "2026-12-01T15:00:00.000Z",
      }),
      { userId: "vera", serviceId: "vault", at: new Date("2026-12-01T10:00:00.000Z") },
    );

    expect(result).toEqual({ granted: false, sources: [] });
  });

  it("не даёт доступ, когда начало не раньше окончания", () => {
    for (const [validFrom, validUntil] of [
      ["2026-12-01T15:00:00.000Z", "2026-12-01T15:00:00.000Z"],
      ["2026-12-01T16:00:00.000Z", "2026-12-01T15:00:00.000Z"],
    ]) {
      const result = calculateAccess(
        onlyPermission({
          id: "p13",
          subject: { type: "user", id: "vera" },
          serviceId: "vault",
          validFrom,
          validUntil,
        }),
        { userId: "vera", serviceId: "vault", at: new Date("2026-12-01T10:00:00.000Z") },
      );

      expect(result).toEqual({ granted: false, sources: [] });
    }
  });
});
