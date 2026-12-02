import { describe, expect, it } from "vitest";
import { calculateAccess } from "../domain/access";
import type { Config, Permission } from "../domain/model";
import { resolveImportConflicts } from "./import-conflicts";
import { seedConfig } from "./seed";

const withPermissions = (...permissions: Permission[]): Config => ({
  ...seedConfig,
  permissions,
});

const annaRepository = (id: string, overrides: Partial<Permission> = {}): Permission => ({
  id,
  subject: { type: "user", id: "anna" },
  serviceId: "repository",
  validFrom: "2026-12-02T06:00:00.000Z",
  validUntil: "2026-12-02T15:00:00.000Z",
  ...overrides,
});

describe("совпадение разрешений", () => {
  it("сравнивает субъект, сервис и обе границы, а не идентификатор", () => {
    const current = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const differentId = withPermissions(annaRepository("p9"));

    expect(resolveImportConflicts(current, differentId).config.permissions).toEqual([
      annaRepository("p9", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    ]);

    const sameIdOtherSubject = withPermissions(
      annaRepository("p7", { subject: { type: "user", id: "boris" } }),
    );
    expect(resolveImportConflicts(current, sameIdOtherSubject).config.permissions).toEqual([
      annaRepository("p7", { subject: { type: "user", id: "boris" } }),
    ]);
  });

  it("берёт момент отзыва из текущей конфигурации и не читает часы", () => {
    const current = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const incoming = withPermissions(annaRepository("p9"));

    const { config } = resolveImportConflicts(current, incoming);

    expect(config.permissions).toEqual([
      annaRepository("p9", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    ]);
    const accessAt = (iso: string) =>
      calculateAccess(config, {
        userId: "anna",
        serviceId: "repository",
        at: new Date(iso),
      });
    expect(accessAt("2026-12-02T08:00:00.000Z").granted).toBe(true);
    expect(accessAt("2026-12-02T10:00:00.000Z").granted).toBe(false);
  });

  it("без отзывов оставляет файл как есть и сохраняет доступ внутри интервала", () => {
    const current = withPermissions(annaRepository("p7"));
    const incoming = withPermissions(annaRepository("p9"));

    const result = resolveImportConflicts(current, incoming);

    expect(result.config).toEqual(incoming);
    expect(result.corrections).toEqual([]);
    expect(
      calculateAccess(result.config, {
        userId: "anna",
        serviceId: "repository",
        at: new Date("2026-12-02T10:00:00.000Z"),
      }).granted,
    ).toBe(true);
  });

  it("берёт отзыв файла, если в текущей конфигурации его нет", () => {
    const current = withPermissions(annaRepository("p7"));
    const incoming = withPermissions(
      annaRepository("p9", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );

    const result = resolveImportConflicts(current, incoming);

    expect(result.config.permissions).toEqual([incoming.permissions[0]]);
    expect(result.corrections).toEqual([]);
  });

  it("из двух отзывов сохраняет более ранний в обе стороны", () => {
    const currentEarlier = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const fileLater = withPermissions(
      annaRepository("p9", { revokedAt: "2026-12-02T10:00:00.000Z" }),
    );
    const later = resolveImportConflicts(currentEarlier, fileLater);
    expect(later.config.permissions).toEqual([
      annaRepository("p9", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    ]);
    expect(later.corrections).toEqual([{ permissionId: "p9" }]);

    const currentLater = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T10:00:00.000Z" }),
    );
    const fileEarlier = withPermissions(
      annaRepository("p9", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const earlier = resolveImportConflicts(currentLater, fileEarlier);
    expect(earlier.config.permissions).toEqual([fileEarlier.permissions[0]]);
    expect(earlier.corrections).toEqual([]);
  });

  it("не переносит отзыв на запись с другим интервалом, сервисом или типом", () => {
    const current = withPermissions(
      annaRepository("p6", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );

    const otherInterval = withPermissions(
      annaRepository("p6", { validUntil: "2026-12-02T14:00:00.000Z" }),
    );
    const otherService = withPermissions(annaRepository("p6", { serviceId: "mail" }));
    const permanent = withPermissions({
      id: "p6",
      subject: { type: "user", id: "anna" },
      serviceId: "repository",
    });

    for (const incoming of [otherInterval, otherService, permanent]) {
      const result = resolveImportConflicts(current, incoming);
      expect(result.config.permissions).toEqual(incoming.permissions);
      expect(result.corrections).toEqual([]);
    }
  });

  it("удаляет отсутствующие в файле записи и не мутирует входные конфигурации", () => {
    const current = withPermissions(
      annaRepository("p6", { revokedAt: "2026-12-02T09:00:00.000Z" }),
      { id: "p7", subject: { type: "user", id: "boris" }, serviceId: "mail" },
    );
    const incoming: Config = {
      users: [seedConfig.users[0]],
      groups: [],
      services: [seedConfig.services[0], seedConfig.services[1]],
      permissions: [seedConfig.permissions[0], seedConfig.permissions[1]],
    };
    const currentBefore = structuredClone(current);
    const incomingBefore = structuredClone(incoming);

    const result = resolveImportConflicts(current, incoming);

    expect(result.config).toEqual(incoming);
    expect(result.corrections).toEqual([]);
    expect(current).toEqual(currentBefore);
    expect(incoming).toEqual(incomingBefore);
  });

  it("сохраняет отзыв группового разрешения из файла без revokedAt", () => {
    const groupTemporary = (id: string): Permission => ({
      id,
      subject: { type: "group", id: "support" },
      serviceId: "mail",
      validFrom: "2026-12-02T06:00:00.000Z",
      validUntil: "2026-12-02T15:00:00.000Z",
    });
    const current = withPermissions({
      ...groupTemporary("g1"),
      revokedAt: "2026-12-02T09:00:00.000Z",
    });
    const incoming = withPermissions(groupTemporary("g9"));

    const result = resolveImportConflicts(current, incoming);

    expect(result.config.permissions).toEqual([
      { ...groupTemporary("g9"), revokedAt: "2026-12-02T09:00:00.000Z" },
    ]);
    expect(result.corrections).toEqual([{ permissionId: "g9" }]);
  });

  it("берёт самый ранний отзыв среди нескольких текущих совпадений", () => {
    const current = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
      annaRepository("p8", { revokedAt: "2026-12-02T10:00:00.000Z" }),
    );
    const incoming = withPermissions(annaRepository("p9"));

    const result = resolveImportConflicts(current, incoming);

    expect(result.config.permissions).toEqual([
      annaRepository("p9", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    ]);
    expect(result.corrections).toEqual([{ permissionId: "p9" }]);
  });

  it("применяет отзыв к каждой одинаковой записи файла и не удаляет дубли", () => {
    const current = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const incoming = withPermissions(annaRepository("p9"), annaRepository("p10"));

    const result = resolveImportConflicts(current, incoming);

    expect(result.config.permissions).toEqual([
      annaRepository("p9", { revokedAt: "2026-12-02T09:00:00.000Z" }),
      annaRepository("p10", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    ]);
    expect(result.corrections).toEqual([{ permissionId: "p9" }, { permissionId: "p10" }]);
  });
});
