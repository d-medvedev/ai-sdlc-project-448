import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Config, Permission } from "../domain/model";
import { resolveImportConflicts } from "./import-conflicts";
import { diffImport, samePermissionContent } from "./import-preview";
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

const diff = (current: Config, incoming: Config) =>
  diffImport(current, incoming, resolveImportConflicts(current, incoming));

const kinds = (current: Config, incoming: Config): string[] =>
  diff(current, incoming).permissions.map((row) => `${row.kind}-${row.permissionId}`);

describe("классификация разрешений", () => {
  it("различает added, removed, changed и совпавшую запись", () => {
    const current = withPermissions(
      { id: "p1", subject: { type: "user", id: "anna" }, serviceId: "ledger" },
      { id: "p2", subject: { type: "user", id: "boris" }, serviceId: "mail" },
      { id: "p3", subject: { type: "user", id: "vera" }, serviceId: "mail" },
    );
    const incoming = withPermissions(
      { id: "p1", subject: { type: "user", id: "anna" }, serviceId: "ledger" },
      { id: "p2", subject: { type: "user", id: "boris" }, serviceId: "repository" },
      { id: "p4", subject: { type: "user", id: "vera" }, serviceId: "mail" },
    );

    expect(kinds(current, incoming)).toEqual(["added-p4", "removed-p3", "changed-p2"]);
  });

  it("считает changed только по содержимому, а не по идентификатору", () => {
    const current = withPermissions(annaRepository("p3"));
    const incoming = withPermissions(annaRepository("p3", { serviceId: "mail" }));

    const result = diff(current, incoming);

    expect(result.permissions).toHaveLength(1);
    expect(result.permissions[0]).toMatchObject({
      kind: "changed",
      permissionId: "p3",
      previous: current.permissions[0],
    });
    expect(samePermissionContent(annaRepository("p3"), annaRepository("p9"))).toBe(true);
  });

  it("AC03: контрольный пример p5/p6/p3 даёт ровно три строки", () => {
    const p6: Permission = { id: "p6", subject: { type: "user", id: "anna" }, serviceId: "mail" };
    const current = withPermissions(...seedConfig.permissions.filter(({ id }) => id !== "p5"), p6);
    const incoming = {
      ...seedConfig,
      permissions: seedConfig.permissions.map((permission) =>
        permission.id === "p3" ? { ...permission, serviceId: "mail" } : permission,
      ),
    };

    expect(kinds(current, incoming)).toEqual(["added-p5", "removed-p6", "changed-p3"]);
  });
});

describe("сохранённые отзывы", () => {
  it("AC04: kept берётся из corrections и подавляет changed/removed", () => {
    const current = withPermissions(
      annaRepository("p6", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const incoming = withPermissions(annaRepository("p6"));

    const result = diff(current, incoming);

    expect(result.permissions.map((row) => row.kind)).toEqual(["kept"]);
    expect(result.permissions[0].permissionId).toBe("p6");
    expect(result.permissions[0].permission.revokedAt).toBe("2026-12-02T09:00:00.000Z");
  });

  it("Q5: одинаковые разрешения с разными id без отзыва дают removed и added", () => {
    const current = withPermissions(annaRepository("p7"));
    const incoming = withPermissions(annaRepository("p9"));

    expect(kinds(current, incoming)).toEqual(["added-p9", "removed-p7"]);
  });

  it("Q5: сохранённый отзыв с другим id даёт только kept", () => {
    const current = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const incoming = withPermissions(annaRepository("p9"));

    expect(kinds(current, incoming)).toEqual(["kept-p9"]);
  });

  it("kept потребляет одно текущее совпадение, оставляя другой дубль removed", () => {
    const current = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
      annaRepository("p8"),
    );
    const incoming = withPermissions(annaRepository("p9"));

    expect(kinds(current, incoming)).toEqual(["removed-p8", "kept-p9"]);
  });

  it("лишние записи файла остаются kept, дедупликация не выполняется", () => {
    const current = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const incoming = withPermissions(annaRepository("p9"), annaRepository("p10"));

    expect(kinds(current, incoming)).toEqual(["kept-p9", "kept-p10"]);
  });

  it("потребление kept не зависит от порядка текущих записей", () => {
    const revoked = annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" });
    const plain = annaRepository("p8");
    const incoming = withPermissions(annaRepository("p9"));

    expect(kinds(withPermissions(revoked, plain), incoming)).toEqual(["removed-p8", "kept-p9"]);
    expect(kinds(withPermissions(plain, revoked), incoming)).toEqual(["removed-p8", "kept-p9"]);
  });

  it("коллизия id показывает kept и changed одновременно без removed и added", () => {
    const current = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
      { id: "p9", subject: { type: "user", id: "boris" }, serviceId: "mail" },
    );
    const incoming = withPermissions(annaRepository("p9"));

    const result = diff(current, incoming);

    expect(kinds(current, incoming)).toEqual(["changed-p9", "kept-p9"]);
    expect(result.permissions[0].previous).toEqual(current.permissions[1]);
  });
});

describe("отзыв в самом файле", () => {
  it("отзыв только в файле даёт changed", () => {
    const current = withPermissions(annaRepository("p6"));
    const incoming = withPermissions(
      annaRepository("p6", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );

    expect(kinds(current, incoming)).toEqual(["changed-p6"]);
  });

  it("более ранний отзыв файла даёт changed, а не kept", () => {
    const current = withPermissions(
      annaRepository("p6", { revokedAt: "2026-12-02T10:00:00.000Z" }),
    );
    const incoming = withPermissions(
      annaRepository("p6", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );

    expect(kinds(current, incoming)).toEqual(["changed-p6"]);
  });

  it("без отзывов kept не появляется", () => {
    const current = withPermissions(annaRepository("p7"));
    const incoming = withPermissions(annaRepository("p7"));

    const result = diff(current, incoming);

    expect(result.permissions).toEqual([]);
    expect(result.entities).toEqual([]);
  });
});

describe("сводка сущностей", () => {
  it("называет переименованный сервис", () => {
    const current = withPermissions(seedConfig.permissions[0]);
    const incoming: Config = {
      ...current,
      services: current.services.map((service) =>
        service.id === "mail" ? { ...service, name: "Почта 2" } : service,
      ),
    };

    const result = diff(current, incoming);

    expect(result.permissions).toEqual([]);
    expect(result.entities).toEqual([
      {
        kind: "services",
        added: [],
        removed: [],
        changed: [{ id: "mail", beforeName: "Почта", afterName: "Почта 2" }],
      },
    ]);
  });

  it("замечает смену состава групп пользователя без строк разрешений", () => {
    const current = withPermissions(seedConfig.permissions[0]);
    const incoming: Config = {
      ...current,
      users: current.users.map((user) =>
        user.id === "anna" ? { ...user, groupIds: ["support"] } : user,
      ),
    };

    const result = diff(current, incoming);

    expect(result.permissions).toEqual([]);
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toMatchObject({
      kind: "users",
      changed: [
        {
          id: "anna",
          beforeName: "Анна Белова",
          afterName: "Анна Белова",
          beforeGroupIds: ["accounting"],
          afterGroupIds: ["support"],
        },
      ],
    });
  });

  it("не считает изменением перестановку и повторы groupIds", () => {
    const current: Config = {
      ...seedConfig,
      users: [{ id: "anna", name: "Анна Белова", groupIds: ["accounting", "support"] }],
      permissions: [],
    };
    const incoming: Config = {
      ...current,
      users: [{ id: "anna", name: "Анна Белова", groupIds: ["support", "accounting", "support"] }],
    };

    expect(diff(current, incoming).entities).toEqual([]);
  });

  it("показывает добавленные и удалённые группы", () => {
    const current = withPermissions();
    const incoming: Config = {
      ...current,
      groups: [
        ...current.groups.filter(({ id }) => id !== "development"),
        {
          id: "finance",
          name: "Финансы",
        },
      ],
    };

    const result = diff(current, incoming);

    expect(result.entities[0]).toMatchObject({
      kind: "groups",
      added: [{ id: "finance", afterName: "Финансы" }],
      removed: [{ id: "development", beforeName: "Разработка" }],
      changed: [],
    });
  });
});

describe("пустой предпросмотр", () => {
  it("совпадающий файл не даёт ни строк, ни сводок", () => {
    const current = withPermissions(...seedConfig.permissions);

    const result = diff(current, seedConfig);

    expect(result.permissions).toEqual([]);
    expect(result.entities).toEqual([]);
  });

  it("изменения только в сущностях не считаются пустым предпросмотром", () => {
    const current = withPermissions(seedConfig.permissions[0]);
    const incoming: Config = {
      ...current,
      users: current.users.map((user) =>
        user.id === "anna" ? { ...user, name: "Анна Смирнова" } : user,
      ),
    };

    const result = diff(current, incoming);

    expect(result.permissions).toEqual([]);
    expect(result.entities.length).toBeGreaterThan(0);
  });

  it("kept не считается пустым предпросмотром", () => {
    const current = withPermissions(
      annaRepository("p6", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const incoming = withPermissions(annaRepository("p6"));

    expect(diff(current, incoming).permissions).toHaveLength(1);
  });
});

describe("чистота модуля", () => {
  it("не читает часы и не обращается к браузеру", () => {
    const source = readFileSync(`${process.cwd()}/src/app/import-preview.ts`, "utf8");

    expect(source).not.toMatch(/Date\.now\(/);
    expect(source).not.toMatch(/new Date\(\)/);
    expect(source).not.toMatch(/localStorage|window\.|document\./);
  });

  it("не мутирует входные конфигурации", () => {
    const current = withPermissions(
      annaRepository("p7", { revokedAt: "2026-12-02T09:00:00.000Z" }),
    );
    const incoming = withPermissions(annaRepository("p9"));
    const currentBefore = structuredClone(current);
    const incomingBefore = structuredClone(incoming);

    diff(current, incoming);

    expect(current).toEqual(currentBefore);
    expect(incoming).toEqual(incomingBefore);
  });
});
