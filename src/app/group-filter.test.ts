import { describe, expect, it } from "vitest";
import type { User } from "../domain/model";
import { filterUsersByGroup, resolveSelectedUser } from "./group-filter";

const users: User[] = [
  { id: "anna", name: "Анна Белова", groupIds: ["accounting"] },
  { id: "boris", name: "Борис Каримов", groupIds: ["support"] },
  { id: "vera", name: "Вера Лисицына", groupIds: ["development", "support"] },
];

const ids = (list: User[]): string[] => list.map((user) => user.id);

describe("отбор сотрудников по группе", () => {
  it("при пустой группе возвращает всех пользователей", () => {
    expect(ids(filterUsersByGroup(users, ""))).toEqual(["anna", "boris", "vera"]);
  });

  it("при выбранной группе возвращает только её участников", () => {
    expect(ids(filterUsersByGroup(users, "support"))).toEqual(["boris", "vera"]);
  });

  it("сохраняет порядок пользователей из конфигурации", () => {
    const reordered = [users[2], users[0], users[1]];

    expect(ids(filterUsersByGroup(reordered, "support"))).toEqual(["vera", "boris"]);
  });

  it("для неизвестной группы возвращает пустой список", () => {
    expect(filterUsersByGroup(users, "missing")).toEqual([]);
  });
});

describe("выбранный сотрудник при смене группы", () => {
  it("сохраняет сотрудника, входящего в выбранную группу", () => {
    expect(resolveSelectedUser(users, "support", "boris")).toBe("boris");
  });

  it("сбрасывает сотрудника, не входящего в выбранную группу", () => {
    expect(resolveSelectedUser(users, "accounting", "boris")).toBe("");
  });

  it("при всех группах сохраняет выбранного сотрудника", () => {
    expect(resolveSelectedUser(users, "", "boris")).toBe("boris");
  });
});
