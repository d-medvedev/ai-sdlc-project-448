import { describe, expect, it } from "vitest";
import { calculateAccess } from "../domain/access";
import { addPermission, applyRevoke, isSamePermission, removePermission } from "./permissions";
import { seedConfig } from "./seed";

const accessOf = (config: typeof seedConfig, userId: string, serviceId: string) =>
  calculateAccess(config, { userId, serviceId, at: new Date("2026-01-01T00:00:00Z") });

const temporaryConfig = (revokedAt: string | undefined) => ({
  ...seedConfig,
  permissions: seedConfig.permissions.map((permission, index) =>
    index === 2
      ? {
          ...permission,
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          revokedAt,
        }
      : permission,
  ),
});

describe("добавление разрешения", () => {
  it("добавляет постоянное разрешение пользователю и не трогает остальные", () => {
    const next = addPermission(seedConfig, { type: "user", id: "vera" }, "ledger");

    expect(next.permissions).toHaveLength(seedConfig.permissions.length + 1);
    expect(next.permissions.slice(0, seedConfig.permissions.length)).toEqual(
      seedConfig.permissions,
    );
    expect(accessOf(next, "vera", "ledger").granted).toBe(true);
  });

  it("добавляет временное разрешение рядом с постоянным", () => {
    const interval = {
      validFrom: "2026-12-01T06:00:00.000Z",
      validUntil: "2026-12-01T15:00:00.000Z",
    };
    const next = addPermission(seedConfig, { type: "user", id: "anna" }, "ledger", interval);

    expect(next.permissions).toHaveLength(seedConfig.permissions.length + 1);
    expect(next.permissions.at(-1)).toMatchObject(interval);
    const added = next.permissions.at(-1);
    const sources = calculateAccess(next, {
      userId: "anna",
      serviceId: "ledger",
      at: new Date("2026-12-01T10:00:00.000Z"),
    }).sources;
    expect(sources).toContainEqual({ kind: "direct", permissionId: added?.id });
    expect(sources).toContainEqual({ kind: "direct", permissionId: "p1" });
  });

  it("не создаёт дубль временного разрешения с теми же границами", () => {
    const interval = {
      validFrom: "2026-12-01T06:00:00.000Z",
      validUntil: "2026-12-01T15:00:00.000Z",
    };
    const first = addPermission(seedConfig, { type: "user", id: "anna" }, "ledger", interval);
    const second = addPermission(first, { type: "user", id: "anna" }, "ledger", interval);

    expect(second).toBe(first);
  });

  it("добавляет второе временное разрешение с другим интервалом", () => {
    const subject = { type: "user", id: "anna" } as const;
    const first = addPermission(seedConfig, subject, "ledger", {
      validFrom: "2026-12-01T06:00:00.000Z",
      validUntil: "2026-12-01T15:00:00.000Z",
    });
    const second = addPermission(first, subject, "ledger", {
      validFrom: "2026-12-02T06:00:00.000Z",
      validUntil: "2026-12-02T15:00:00.000Z",
    });

    expect(second.permissions).toHaveLength(seedConfig.permissions.length + 2);
  });

  it("считает постоянное и временное разрешения на одну пару разными", () => {
    const permanent = addPermission(seedConfig, { type: "user", id: "anna" }, "ledger");
    const temporary = addPermission(permanent, { type: "user", id: "anna" }, "ledger", {
      validFrom: "2026-12-01T06:00:00.000Z",
      validUntil: "2026-12-01T15:00:00.000Z",
    });

    expect(permanent).toBe(seedConfig);
    expect(temporary.permissions).toHaveLength(seedConfig.permissions.length + 1);
  });

  it("добавляет разрешение группе, и доступ получают её участники", () => {
    const next = addPermission(seedConfig, { type: "group", id: "support" }, "ledger");

    expect(accessOf(next, "boris", "ledger").granted).toBe(true);
    expect(accessOf(next, "vera", "ledger").granted).toBe(false);
  });

  it("не создаёт дубль уже выданного разрешения", () => {
    const next = addPermission(seedConfig, { type: "user", id: "anna" }, "ledger");

    expect(next).toEqual(seedConfig);
  });

  it("не мутирует исходную конфигурацию и выдаёт уникальные идентификаторы", () => {
    const before = structuredClone(seedConfig);
    const first = addPermission(seedConfig, { type: "user", id: "vera" }, "ledger");
    const second = addPermission(first, { type: "user", id: "vera" }, "mail");

    expect(seedConfig).toEqual(before);
    const ids = second.permissions.map((permission) => permission.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("отзыв разрешения", () => {
  it("убирает только выбранное разрешение", () => {
    const next = removePermission(seedConfig, "p1");

    expect(next.permissions.map((permission) => permission.id)).toEqual(["p2", "p3", "p4", "p5"]);
  });

  it("сохраняет независимый источник доступа того же сотрудника", () => {
    const next = removePermission(seedConfig, "p1");
    const result = accessOf(next, "anna", "ledger");

    expect(result.granted).toBe(true);
    expect(result.sources).toEqual([{ kind: "group", permissionId: "p2", groupId: "accounting" }]);
  });

  it("закрывает доступ, когда источник был единственным", () => {
    const next = removePermission(seedConfig, "p3");

    expect(accessOf(next, "boris", "repository").granted).toBe(false);
  });

  it("не меняет конфигурацию при неизвестном идентификаторе", () => {
    expect(removePermission(seedConfig, "missing")).toEqual(seedConfig);
  });
});

describe("отзыв разрешения", () => {
  it("пишет первый момент отзыва и не трогает другие записи и списки", () => {
    const next = applyRevoke(temporaryConfig(undefined), "p3", "2026-03-01T06:00:00.000Z");
    const index = next.permissions.findIndex(({ id }) => id === "p3");

    expect(next.permissions[index].revokedAt).toBe("2026-03-01T06:00:00.000Z");
    expect(next.permissions.filter(({ id }) => id !== "p3")).toEqual(
      seedConfig.permissions.filter(({ id }) => id !== "p3"),
    );
    expect(next.users).toEqual(seedConfig.users);
    expect(next.groups).toEqual(seedConfig.groups);
    expect(next.services).toEqual(seedConfig.services);
  });

  it("не перезаписывает первый момент отзыва при повторном вызове", () => {
    const first = applyRevoke(temporaryConfig(undefined), "p3", "2026-03-01T06:00:00.000Z");
    const second = applyRevoke(first, "p3", "2026-03-01T09:00:00.000Z");
    const index = first.permissions.findIndex(({ id }) => id === "p3");

    expect(second).toEqual(first);
    expect(second.permissions[index].revokedAt).toBe("2026-03-01T06:00:00.000Z");
  });

  it("не меняет конфигурацию при неизвестном идентификаторе", () => {
    expect(applyRevoke(temporaryConfig(undefined), "missing", "2026-03-01T06:00:00.000Z")).toEqual(
      temporaryConfig(undefined),
    );
  });

  it("отозванное разрешение остаётся дубликатом при повторной выдаче", () => {
    const revoked = temporaryConfig("2026-03-01T06:00:00.000Z");
    const added = addPermission(revoked, { type: "user", id: "boris" }, "repository", {
      validFrom: "2026-12-01T06:00:00.000Z",
      validUntil: "2026-12-01T15:00:00.000Z",
    });

    expect(added).toEqual(revoked);
  });

  it("выдача новым интервалом после отзыва создаёт отдельную запись", () => {
    const revoked = temporaryConfig("2026-03-01T06:00:00.000Z");
    const next = addPermission(revoked, { type: "user", id: "boris" }, "repository", {
      validFrom: "2026-12-02T06:00:00.000Z",
      validUntil: "2026-12-02T15:00:00.000Z",
    });

    expect(next.permissions).toHaveLength(revoked.permissions.length + 1);
  });
});

describe("совпадение разрешений", () => {
  const permission = {
    id: "p7",
    subject: { type: "user", id: "anna" } as const,
    serviceId: "repository",
    validFrom: "2026-12-02T06:00:00.000Z",
    validUntil: "2026-12-02T15:00:00.000Z",
  };

  it("сравнивает нормализованные границы и не смотрит на id", () => {
    expect(
      isSamePermission(permission, {
        ...permission,
        id: "p9",
        validFrom: "2026-12-02T09:00:00+03:00",
      }),
    ).toBe(true);
  });

  it("различает границы, субъекта, сервис и постоянное разрешение", () => {
    expect(
      isSamePermission(permission, {
        ...permission,
        validUntil: "2026-12-02T14:00:00.000Z",
      }),
    ).toBe(false);
    expect(
      isSamePermission(permission, {
        ...permission,
        subject: { type: "user", id: "boris" },
      }),
    ).toBe(false);
    expect(isSamePermission(permission, { ...permission, serviceId: "mail" })).toBe(false);
    expect(
      isSamePermission(permission, {
        id: "p7",
        subject: { type: "user", id: "anna" },
        serviceId: "repository",
      }),
    ).toBe(false);
  });
});
