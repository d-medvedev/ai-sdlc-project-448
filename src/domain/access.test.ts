import { describe, expect, it } from "vitest";
import { calculateAccess, explainAccess, permissionState } from "./access";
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

describe("отзыв временного разрешения", () => {
  const configWith = (permissions: Config["permissions"]): Config => ({
    ...config,
    permissions,
  });

  const temporary = (
    id: string,
    subject: Config["permissions"][number]["subject"],
    serviceId: string,
    overrides: Partial<Config["permissions"][number]> = {},
  ): Config["permissions"][number] => ({
    id,
    subject,
    serviceId,
    validFrom: "2026-12-01T06:00:00.000Z",
    validUntil: "2026-12-01T15:00:00.000Z",
    ...overrides,
  });

  const revoked = (revokedAt: string | undefined) =>
    configWith([temporary("pr1", { type: "user", id: "boris" }, "repository", { revokedAt })]);

  it("даёт доступ до момента отзыва внутри интервала", () => {
    const result = calculateAccess(revoked("2026-12-01T10:00:00.000Z"), {
      userId: "boris",
      serviceId: "repository",
      at: new Date("2026-12-01T09:00:00.000Z"),
    });

    expect(result).toEqual({ granted: true, sources: [{ kind: "direct", permissionId: "pr1" }] });
  });

  it("не даёт доступ с момента отзыва включительно", () => {
    const result = calculateAccess(revoked("2026-12-01T10:00:00.000Z"), {
      userId: "boris",
      serviceId: "repository",
      at: new Date("2026-12-01T10:00:00.000Z"),
    });

    expect(result).toEqual({ granted: false, sources: [] });
  });

  it("не даёт доступ после момента отзыва", () => {
    const result = calculateAccess(revoked("2026-12-01T10:00:00.000Z"), {
      userId: "boris",
      serviceId: "repository",
      at: new Date("2026-12-01T14:59:00.000Z"),
    });

    expect(result).toEqual({ granted: false, sources: [] });
  });
});

describe("положение отзыва относительно интервала", () => {
  const configWith = (permissions: Config["permissions"]): Config => ({
    ...config,
    permissions,
  });

  const inside = (revokedAt: string | undefined) =>
    configWith([
      {
        id: "pr2",
        subject: { type: "user", id: "boris" },
        serviceId: "repository",
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
        revokedAt,
      },
    ]);

  it("отзыв до начала интервала не даёт доступ при любом моменте внутри интервала", () => {
    for (const moment of [
      "2026-12-01T06:00:00.000Z",
      "2026-12-01T10:00:00.000Z",
      "2026-12-01T14:59:00.000Z",
    ]) {
      const result = calculateAccess(inside("2026-12-01T05:00:00.000Z"), {
        userId: "boris",
        serviceId: "repository",
        at: new Date(moment),
      });

      expect(result).toEqual({ granted: false, sources: [] });
    }
  });

  it("отзыв после окончания интервала не влияет на доступ внутри интервала", () => {
    const result = calculateAccess(inside("2026-12-01T16:00:00.000Z"), {
      userId: "boris",
      serviceId: "repository",
      at: new Date("2026-12-01T10:00:00.000Z"),
    });

    expect(result).toEqual({ granted: true, sources: [{ kind: "direct", permissionId: "pr2" }] });
  });

  it("полуоткрытая граница окончания остаётся: момент окончания не включается и после отзыва", () => {
    const result = calculateAccess(inside("2026-12-01T16:00:00.000Z"), {
      userId: "boris",
      serviceId: "repository",
      at: new Date("2026-12-01T15:00:00.000Z"),
    });

    expect(result).toEqual({ granted: false, sources: [] });
  });
});

describe("некорректный отзыв", () => {
  const configWith = (permissions: Config["permissions"]): Config => ({
    ...config,
    permissions,
  });

  it("не даёт доступ при неразбираемом revokedAt временного разрешения", () => {
    const result = calculateAccess(
      configWith([
        {
          id: "pr3",
          subject: { type: "user", id: "vera" },
          serviceId: "vault",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          revokedAt: "not-a-date",
        },
      ]),
      { userId: "vera", serviceId: "vault", at: new Date("2026-12-01T10:00:00.000Z") },
    );

    expect(result).toEqual({ granted: false, sources: [] });
  });

  it("постоянное разрешение с revokedAt (дефект данных) неактивно при любом моменте", () => {
    const defective = configWith([
      {
        id: "pr4",
        subject: { type: "user", id: "boris" },
        serviceId: "ledger",
        revokedAt: "2026-12-01T10:00:00.000Z",
      },
    ]);

    for (const moment of ["1990-01-01T00:00:00Z", "2100-12-31T23:59:00Z"]) {
      const result = calculateAccess(defective, {
        userId: "boris",
        serviceId: "ledger",
        at: new Date(moment),
      });

      expect(result).toEqual({ granted: false, sources: [] });
    }
  });
});

describe("отзыв временного разрешения группы", () => {
  const configWith = (permissions: Config["permissions"]): Config => ({
    ...config,
    permissions,
  });

  const groupRevoked = (revokedAt: string | undefined) =>
    configWith([
      {
        id: "pr5",
        subject: { type: "group", id: "accounting" },
        serviceId: "vault",
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
        revokedAt,
      },
    ]);

  it("до момента отзыва даёт групповой источник участнику", () => {
    const result = calculateAccess(groupRevoked("2026-12-01T10:00:00.000Z"), {
      userId: "anna",
      serviceId: "vault",
      at: new Date("2026-12-01T09:00:00.000Z"),
    });

    expect(result).toEqual({
      granted: true,
      sources: [{ kind: "group", permissionId: "pr5", groupId: "accounting" }],
    });
  });

  it("с момента отзыва при отсутствии других источников закрывает доступ", () => {
    const result = calculateAccess(groupRevoked("2026-12-01T10:00:00.000Z"), {
      userId: "anna",
      serviceId: "vault",
      at: new Date("2026-12-01T10:00:00.000Z"),
    });

    expect(result).toEqual({ granted: false, sources: [] });
  });
});

describe("два прямых временных разрешения на один сервис", () => {
  const configWith = (permissions: Config["permissions"]): Config => ({
    ...config,
    permissions,
  });

  const twoDirect = (revokedAt: string | undefined) =>
    configWith([
      {
        id: "pr6",
        subject: { type: "user", id: "boris" },
        serviceId: "ledger",
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
        revokedAt,
      },
      {
        id: "pr7",
        subject: { type: "user", id: "boris" },
        serviceId: "ledger",
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
      },
    ]);

  it("после отзыва первого оставляет доступ со вторым источником", () => {
    const result = calculateAccess(twoDirect("2026-12-01T10:00:00.000Z"), {
      userId: "boris",
      serviceId: "ledger",
      at: new Date("2026-12-01T10:00:00.000Z"),
    });

    expect(result).toEqual({
      granted: true,
      sources: [{ kind: "direct", permissionId: "pr7" }],
    });
  });

  it("до момента отзыва первого содержит оба прямых источника в порядке выдачи", () => {
    const result = calculateAccess(twoDirect("2026-12-01T10:00:00.000Z"), {
      userId: "boris",
      serviceId: "ledger",
      at: new Date("2026-12-01T09:00:00.000Z"),
    });

    expect(result).toEqual({
      granted: true,
      sources: [
        { kind: "direct", permissionId: "pr6" },
        { kind: "direct", permissionId: "pr7" },
      ],
    });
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

describe("единый механизм состояний расчёта и объяснения", () => {
  const userId = "boris";
  const serviceId = "repository";

  const base = (permissions: Config["permissions"]): Config => ({
    users: [{ id: userId, name: "Борис Каримов", groupIds: [] }],
    groups: [],
    services: [{ id: serviceId, name: "Репозиторий" }],
    permissions,
  });

  const temporary = (
    id: string,
    overrides: Partial<Config["permissions"][number]> = {},
  ): Config["permissions"][number] => ({
    id,
    subject: { type: "user", id: userId },
    serviceId,
    validFrom: "2026-12-01T06:00:00.000Z",
    validUntil: "2026-12-01T15:00:00.000Z",
    ...overrides,
  });

  const moments = ["05:00", "06:00", "09:00", "10:00", "14:59", "15:00", "16:00"].map(
    (hour) => new Date(`2026-12-01T${hour}:00.000Z`),
  );

  const configurations: { name: string; config: Config }[] = [
    {
      name: "постоянное",
      config: base([{ id: "permanent", subject: { type: "user", id: userId }, serviceId }]),
    },
    { name: "временное без отзыва", config: base([temporary("temporary")]) },
    {
      name: "отозванное внутри интервала",
      config: base([temporary("revoked-inside", { revokedAt: "2026-12-01T10:00:00.000Z" })]),
    },
    {
      name: "отозванное до начала",
      config: base([temporary("revoked-before", { revokedAt: "2026-12-01T04:00:00.000Z" })]),
    },
    {
      name: "отозванное после окончания",
      config: base([temporary("revoked-after", { revokedAt: "2026-12-01T18:00:00.000Z" })]),
    },
    { name: "дефектное", config: base([temporary("defective", { validUntil: undefined })]) },
  ];

  it("каждый источник расчёта — active-строка объяснения, и наоборот", () => {
    for (const { config } of configurations) {
      for (const at of moments) {
        const result = calculateAccess(config, { userId, serviceId, at });
        const explanation = explainAccess(config, { userId, serviceId, at });
        const active = explanation.items
          .filter((item) => item.status === "active")
          .map(({ status: _status, ...source }) => source);

        expect(active).toEqual(result.sources);
        expect(result.granted).toBe(active.length > 0);
        for (const source of result.sources) {
          const item = explanation.items.find(
            ({ permissionId }) => permissionId === source.permissionId,
          );
          expect(item).toMatchObject({ ...source, status: "active" });
        }
      }
    }
  });

  it("дефектная запись не попадает ни в источники, ни в объяснение", () => {
    const defective = configurations.find(({ name }) => name === "дефектное")!.config;

    for (const at of moments) {
      const result = calculateAccess(defective, { userId, serviceId, at });
      const explanation = explainAccess(defective, { userId, serviceId, at });

      expect(result).toEqual({ granted: false, sources: [] });
      expect(explanation.items).toEqual([]);
    }
  });
});

describe("порядок состояний разрешения", () => {
  const permission = {
    id: "pr",
    subject: { type: "user" as const, id: "boris" },
    serviceId: "repository",
    validFrom: "2026-12-01T06:00:00.000Z",
    validUntil: "2026-12-01T15:00:00.000Z",
  };

  const cases: { revokedAt?: string; at: string; expected: string }[] = [
    { at: "2026-12-01T05:00:00.000Z", expected: "pending" },
    { at: "2026-12-01T06:00:00.000Z", expected: "active" },
    { at: "2026-12-01T14:59:00.000Z", expected: "active" },
    { at: "2026-12-01T15:00:00.000Z", expected: "expired" },
    { at: "2026-12-01T16:00:00.000Z", expected: "expired" },
    { revokedAt: "2026-12-01T10:00:00.000Z", at: "2026-12-01T05:00:00.000Z", expected: "pending" },
    { revokedAt: "2026-12-01T10:00:00.000Z", at: "2026-12-01T09:00:00.000Z", expected: "active" },
    {
      revokedAt: "2026-12-01T10:00:00.000Z",
      at: "2026-12-01T10:00:00.000Z",
      expected: "revoked",
    },
    {
      revokedAt: "2026-12-01T10:00:00.000Z",
      at: "2026-12-01T14:59:00.000Z",
      expected: "revoked",
    },
    {
      revokedAt: "2026-12-01T10:00:00.000Z",
      at: "2026-12-01T16:00:00.000Z",
      expected: "revoked",
    },
    { revokedAt: "2026-12-01T04:00:00.000Z", at: "2026-12-01T03:59:00.000Z", expected: "pending" },
    { revokedAt: "2026-12-01T04:00:00.000Z", at: "2026-12-01T04:00:00.000Z", expected: "revoked" },
    { revokedAt: "2026-12-01T04:00:00.000Z", at: "2026-12-01T05:00:00.000Z", expected: "revoked" },
    { revokedAt: "2026-12-01T04:00:00.000Z", at: "2026-12-01T12:00:00.000Z", expected: "revoked" },
    { revokedAt: "2026-12-01T06:00:00.000Z", at: "2026-12-01T06:00:00.000Z", expected: "revoked" },
    { revokedAt: "2026-12-01T18:00:00.000Z", at: "2026-12-01T16:00:00.000Z", expected: "expired" },
    { revokedAt: "2026-12-01T15:00:00.000Z", at: "2026-12-01T16:00:00.000Z", expected: "expired" },
  ];

  it.each(cases)("$expected при revokedAt=$revokedAt и at=$at", ({ revokedAt, at, expected }) => {
    expect(permissionState({ ...permission, revokedAt }, new Date(at))).toBe(expected);
  });
});

describe("постоянные и дефектные записи в состоянии", () => {
  const permanent = {
    id: "permanent",
    subject: { type: "user" as const, id: "boris" },
    serviceId: "repository",
  };

  it("постоянное разрешение активно при любом моменте", () => {
    for (const moment of ["1990-01-01T00:00:00Z", "2100-12-31T23:59:00Z"]) {
      expect(permissionState(permanent, new Date(moment))).toBe("active");
    }
  });

  const defective: { name: string; permission: Config["permissions"][number] }[] = [
    {
      name: "одна граница начала",
      permission: { ...permanent, validFrom: "2026-12-01T06:00:00.000Z" },
    },
    {
      name: "одна граница окончания",
      permission: { ...permanent, validUntil: "2026-12-01T15:00:00.000Z" },
    },
    {
      name: "неразбираемая граница",
      permission: {
        ...permanent,
        validFrom: "not-a-date",
        validUntil: "2026-12-01T15:00:00.000Z",
      },
    },
    {
      name: "начало равно окончанию",
      permission: {
        ...permanent,
        validFrom: "2026-12-01T15:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
      },
    },
    {
      name: "начало позже окончания",
      permission: {
        ...permanent,
        validFrom: "2026-12-01T16:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
      },
    },
    {
      name: "неразбираемый revokedAt",
      permission: {
        ...permanent,
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
        revokedAt: "not-a-date",
      },
    },
    {
      name: "revokedAt у постоянного",
      permission: { ...permanent, revokedAt: "2026-12-01T10:00:00.000Z" },
    },
  ];

  it.each(defective)("$name не получает состояния при любом моменте", ({ permission }) => {
    for (const moment of ["1990-01-01T00:00:00Z", "2100-12-31T23:59:00Z"]) {
      expect(permissionState(permission, new Date(moment))).toBe("invalid");
    }
  });

  it.each(defective)("$name неактивно и не попадает в объяснение", ({ permission }) => {
    const config: Config = {
      users: [{ id: "boris", name: "Борис Каримов", groupIds: [] }],
      groups: [],
      services: [{ id: "repository", name: "Репозиторий" }],
      permissions: [permission],
    };
    const at = new Date("2026-12-01T10:00:00.000Z");

    expect(calculateAccess(config, { userId: "boris", serviceId: "repository", at })).toEqual({
      granted: false,
      sources: [],
    });
    expect(explainAccess(config, { userId: "boris", serviceId: "repository", at })).toEqual({
      items: [],
    });
  });
});

describe("объяснение перечисляет связанные разрешения пары", () => {
  const config: Config = {
    users: [
      { id: "anna", name: "Анна Белова", groupIds: ["accounting", "support"] },
      { id: "boris", name: "Борис Каримов", groupIds: [] },
    ],
    groups: [
      { id: "accounting", name: "Бухгалтерия" },
      { id: "development", name: "Разработка" },
      { id: "support", name: "Поддержка" },
    ],
    services: [
      { id: "ledger", name: "Учёт" },
      { id: "mail", name: "Почта" },
    ],
    permissions: [
      {
        id: "group-support",
        subject: { type: "group", id: "support" },
        serviceId: "ledger",
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
        revokedAt: "2026-12-01T10:00:00.000Z",
      },
      { id: "other-user", subject: { type: "user", id: "boris" }, serviceId: "ledger" },
      {
        id: "direct",
        subject: { type: "user", id: "anna" },
        serviceId: "ledger",
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
      },
      {
        id: "group-accounting-expired",
        subject: { type: "group", id: "accounting" },
        serviceId: "ledger",
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T09:00:00.000Z",
      },
      {
        id: "other-group",
        subject: { type: "group", id: "development" },
        serviceId: "ledger",
      },
      {
        id: "group-accounting-pending",
        subject: { type: "group", id: "accounting" },
        serviceId: "ledger",
        validFrom: "2026-12-01T14:00:00.000Z",
        validUntil: "2026-12-01T16:00:00.000Z",
      },
      {
        id: "other-service",
        subject: { type: "group", id: "accounting" },
        serviceId: "mail",
      },
    ],
  };

  it("идёт прямыми, затем групповыми по конфигурации и пропускает чужие записи", () => {
    const explanation = explainAccess(config, {
      userId: "anna",
      serviceId: "ledger",
      at: new Date("2026-12-01T12:00:00.000Z"),
    });

    expect(explanation.items).toEqual([
      { kind: "direct", permissionId: "direct", status: "active" },
      { kind: "group", permissionId: "group-support", groupId: "support", status: "revoked" },
      {
        kind: "group",
        permissionId: "group-accounting-expired",
        groupId: "accounting",
        status: "expired",
      },
      {
        kind: "group",
        permissionId: "group-accounting-pending",
        groupId: "accounting",
        status: "pending",
      },
    ]);
  });
});
