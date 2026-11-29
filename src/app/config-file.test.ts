import { describe, expect, it } from "vitest";
import { CONFIG_VERSION, exportConfig, parseConfigFile } from "./config-file";
import { seedConfig } from "./seed";

const parseWith = (change: (file: Record<string, any>) => void) => {
  const file = JSON.parse(exportConfig(seedConfig));
  change(file);
  return parseConfigFile(JSON.stringify(file));
};

const errorsOf = (result: ReturnType<typeof parseConfigFile>) => (result.ok ? [] : result.errors);

describe("экспорт и импорт конфигурации", () => {
  it("пишет в файл целочисленную версию формата", () => {
    const file = JSON.parse(exportConfig(seedConfig));

    expect(file.version).toBe(CONFIG_VERSION);
    expect(Number.isInteger(file.version)).toBe(true);
  });

  it("пишет версию 3", () => {
    expect(JSON.parse(exportConfig(seedConfig)).version).toBe(3);
  });

  it("сохраняет моменты временного разрешения при экспорте и импорте", () => {
    const config = {
      ...seedConfig,
      permissions: [
        {
          ...seedConfig.permissions[0],
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
        },
      ],
    };

    expect(parseConfigFile(exportConfig(config))).toEqual({ ok: true, config });
  });

  it("возвращает ту же конфигурацию после экспорта и импорта", () => {
    const result = parseConfigFile(exportConfig(seedConfig));

    expect(result).toEqual({ ok: true, config: seedConfig });
  });

  it("принимает пустую конфигурацию", () => {
    const empty = { users: [], groups: [], services: [], permissions: [] };

    expect(parseConfigFile(exportConfig(empty))).toEqual({ ok: true, config: empty });
  });

  it("игнорирует неизвестные поля, чтобы файлы с будущими необязательными полями читались", () => {
    const result = parseWith((file) => {
      file.exportedBy = "later";
      file.users[0].nickname = "an";
    });

    expect(result).toEqual({ ok: true, config: seedConfig });
  });
});

describe("проверка файла импорта", () => {
  it("отвергает текст, который не разбирается как JSON", () => {
    expect(errorsOf(parseConfigFile("{oops"))).toEqual(["Файл не разбирается как JSON"]);
  });

  it("отвергает корень, который не объект", () => {
    expect(errorsOf(parseConfigFile("[]"))).toEqual(["Файл должен содержать объект конфигурации"]);
    expect(errorsOf(parseConfigFile("null"))).toEqual([
      "Файл должен содержать объект конфигурации",
    ]);
  });

  it("отвергает файл без версии", () => {
    expect(errorsOf(parseWith((file) => delete file.version))).toEqual([
      "Нет поля version с целым числом",
    ]);
  });

  it("отвергает нецелую версию", () => {
    expect(errorsOf(parseWith((file) => (file.version = "1")))).toEqual([
      "Нет поля version с целым числом",
    ]);
  });

  it("отвергает версию новее поддерживаемой", () => {
    expect(errorsOf(parseWith((file) => (file.version = CONFIG_VERSION + 1)))).toEqual([
      `Версия формата ${CONFIG_VERSION + 1} новее поддерживаемой ${CONFIG_VERSION}`,
    ]);
  });

  it("принимает файлы версий 1 и 2", () => {
    expect(parseWith((file) => (file.version = 1))).toEqual({ ok: true, config: seedConfig });
    expect(parseWith((file) => (file.version = 2))).toEqual({ ok: true, config: seedConfig });
  });

  it("отвергает версию меньше единицы отдельным сообщением", () => {
    expect(errorsOf(parseWith((file) => (file.version = 0)))).toEqual([
      "Неподдерживаемая версия формата 0",
    ]);
  });

  it("отвергает файл версии 1 с полями интервала целиком", () => {
    for (const field of ["validFrom", "validUntil"]) {
      const result = parseWith((file) => {
        file.version = 1;
        file.permissions[0][field] = "2026-12-01T06:00:00.000Z";
      });

      expect(errorsOf(result)).toEqual([
        "permissions[0]: поля validFrom и validUntil не поддерживаются в версии 1",
      ]);
    }
  });

  it("отвергает отсутствующий список", () => {
    expect(errorsOf(parseWith((file) => delete file.groups))).toEqual([
      "Поле groups должно быть списком",
    ]);
  });

  it("отвергает запись неправильной формы с указанием места", () => {
    expect(errorsOf(parseWith((file) => (file.users[1].name = 5)))).toEqual([
      "users[1]: поле name должно быть непустой строкой",
    ]);
  });

  it("отвергает повтор идентификатора", () => {
    const result = parseWith((file) => (file.services[1].id = "ledger"));

    expect(errorsOf(result)).toContain("services[1]: идентификатор «ledger» уже занят");
  });

  it("отвергает разрешение на несуществующего пользователя", () => {
    const result = parseWith((file) => (file.permissions[0].subject.id = "nobody"));

    expect(errorsOf(result)).toEqual(["permissions[0]: нет пользователя «nobody»"]);
  });

  it("отвергает разрешение на несуществующую группу", () => {
    const result = parseWith((file) => (file.permissions[1].subject.id = "ghosts"));

    expect(errorsOf(result)).toEqual(["permissions[1]: нет группы «ghosts»"]);
  });

  it("отвергает разрешение на несуществующий сервис", () => {
    const result = parseWith((file) => (file.permissions[2].serviceId = "vault"));

    expect(errorsOf(result)).toEqual(["permissions[2]: нет сервиса «vault»"]);
  });

  it("отвергает пользователя в несуществующей группе", () => {
    const result = parseWith((file) => file.users[0].groupIds.push("ghosts"));

    expect(errorsOf(result)).toEqual(["users[0]: нет группы «ghosts»"]);
  });

  it("отвергает неизвестный тип субъекта", () => {
    const result = parseWith((file) => (file.permissions[0].subject.type = "team"));

    expect(errorsOf(result)).toEqual(["permissions[0]: тип субъекта должен быть user или group"]);
  });

  it("собирает все ошибки файла, а не только первую", () => {
    const result = parseWith((file) => {
      file.permissions[0].serviceId = "vault";
      file.permissions[1].subject.id = "ghosts";
    });

    expect(errorsOf(result)).toHaveLength(2);
  });
});

describe("интервалы в файлах версий 2 и 3", () => {
  const versions = [2, 3] as const;

  const intervalFile = (version: number, validFrom: unknown, validUntil: unknown) => {
    const file = JSON.parse(exportConfig(seedConfig)) as Record<string, unknown>;
    file.version = version;
    file.permissions = [
      { ...seedConfig.permissions[0], validFrom, validUntil },
      ...seedConfig.permissions.slice(1),
    ];
    return JSON.stringify(file);
  };

  const intervalErrors = (version: number, validFrom: unknown, validUntil: unknown) =>
    errorsOf(parseConfigFile(intervalFile(version, validFrom, validUntil)));

  const temporaryPermission = (version: number, revokedAt?: string) =>
    JSON.stringify({
      version,
      ...seedConfig,
      permissions: [
        {
          ...seedConfig.permissions[2],
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          ...(revokedAt !== undefined ? { revokedAt } : {}),
        },
      ],
    });

  it("принимает временное разрешение без revokedAt в версиях 2 и 3", () => {
    for (const version of versions) {
      const result = parseConfigFile(temporaryPermission(version));

      expect(result).toEqual({
        ok: true,
        config: {
          ...seedConfig,
          permissions: [
            {
              ...seedConfig.permissions[2],
              validFrom: "2026-12-01T06:00:00.000Z",
              validUntil: "2026-12-01T15:00:00.000Z",
            },
          ],
        },
      });
    }
  });

  it("принимает канонические границы и нормализует их к миллисекундам в версиях 2 и 3", () => {
    for (const version of versions) {
      const result = parseConfigFile(
        intervalFile(version, "2026-12-01T06:00:00Z", "2026-12-01T15:00:00.000Z"),
      );

      expect(result).toEqual({
        ok: true,
        config: {
          ...seedConfig,
          permissions: [
            {
              ...seedConfig.permissions[0],
              validFrom: "2026-12-01T06:00:00.000Z",
              validUntil: "2026-12-01T15:00:00.000Z",
            },
            ...seedConfig.permissions.slice(1),
          ],
        },
      });
    }
  });

  it("отвергает одиночную границу в версиях 2 и 3 (явно по версии, не по CONFIG_VERSION)", () => {
    for (const version of versions) {
      const result = parseConfigFile(intervalFile(version, "2026-12-01T06:00:00.000Z", undefined));

      expect(errorsOf(result)).toEqual([
        "permissions[0]: нужны обе границы интервала validFrom и validUntil",
      ]);
      const file = JSON.parse(intervalFile(version, "2026-12-01T06:00:00.000Z", undefined));
      expect(file.version).toBe(version);
    }
  });

  it("отвергает null и пустую строку вместо границы в версиях 2 и 3", () => {
    for (const version of versions) {
      for (const value of [null, ""]) {
        expect(intervalErrors(version, "2026-12-01T06:00:00.000Z", value)).toEqual([
          "permissions[0]: поле validUntil должно быть моментом UTC",
        ]);
      }
    }
  });

  it("отвергает строку без зоны в версиях 2 и 3", () => {
    for (const version of versions) {
      expect(intervalErrors(version, "2026-12-01T09:00", "2026-12-01T15:00:00.000Z")).toEqual([
        "permissions[0]: поле validFrom должно быть моментом UTC",
      ]);
    }
  });

  it("отвергает смещение вместо Z в версиях 2 и 3", () => {
    for (const version of versions) {
      expect(
        intervalErrors(version, "2026-12-01T09:00:00+03:00", "2026-12-01T15:00:00.000Z"),
      ).toEqual(["permissions[0]: поле validFrom должно быть моментом UTC"]);
    }
  });

  it("отвергает несуществующую календарную дату в версиях 2 и 3", () => {
    for (const version of versions) {
      expect(
        intervalErrors(version, "2026-02-30T00:00:00.000Z", "2026-03-01T00:00:00.000Z"),
      ).toEqual(["permissions[0]: поле validFrom должно быть моментом UTC"]);
    }
  });

  it("отвергает начало не раньше окончания в версиях 2 и 3", () => {
    for (const version of versions) {
      for (const validFrom of ["2026-12-01T15:00:00.000Z", "2026-12-01T16:00:00.000Z"]) {
        expect(intervalErrors(version, validFrom, "2026-12-01T15:00:00.000Z")).toEqual([
          "permissions[0]: начало интервала должно быть раньше окончания",
        ]);
      }
    }
  });

  it("не меняет сохранённую конфигурацию при ошибке интервала в версиях 2 и 3", () => {
    const key = "access-policy-simulator:config";
    const saved = exportConfig(seedConfig);
    localStorage.setItem(key, saved);

    for (const version of versions) {
      const result = parseConfigFile(
        intervalFile(version, "2026-12-01T09:00", "2026-12-01T15:00:00.000Z"),
      );

      expect(result.ok).toBe(false);
      expect(localStorage.getItem(key)).toBe(saved);
    }
  });
});

describe("отзыв в файле конфигурации", () => {
  const revokedFile = (
    version: number,
    permission: (base: Record<string, unknown>) => Record<string, unknown>,
  ) => {
    const file = JSON.parse(exportConfig(seedConfig)) as Record<string, unknown>;
    file.version = version;
    file.permissions = (file.permissions as Record<string, unknown>[]).map((item, index) =>
      index === 2
        ? permission(
            version < 2
              ? { ...item }
              : {
                  ...item,
                  validFrom: "2026-12-01T06:00:00.000Z",
                  validUntil: "2026-12-01T15:00:00.000Z",
                },
          )
        : item,
    );
    return JSON.stringify(file);
  };

  it("принимает файлы версий 1, 2 и 3", () => {
    for (const version of [1, 2, 3]) {
      expect(parseConfigFile(JSON.stringify({ version, ...seedConfig }))).toEqual({
        ok: true,
        config: seedConfig,
      });
    }
  });

  it("отвергает собственный ключ revokedAt в файле версии 1", () => {
    const result = parseConfigFile(
      revokedFile(1, (base) => ({ ...base, revokedAt: "2026-03-01T06:00:00.000Z" })),
    );

    expect(errorsOf(result)).toEqual([
      "permissions[2]: поле revokedAt не поддерживается в версии 1",
    ]);
  });

  it("отвергает собственный ключ revokedAt в файле версии 2", () => {
    const result = parseConfigFile(
      revokedFile(2, (base) => ({ ...base, revokedAt: "2026-03-01T06:00:00.000Z" })),
    );

    expect(errorsOf(result)).toEqual([
      "permissions[2]: поле revokedAt не поддерживается в версии 2",
    ]);
  });

  it("отвергает revokedAt у постоянного разрешения в версии 3", () => {
    const file = JSON.parse(exportConfig(seedConfig)) as Record<string, unknown>;
    file.version = 3;
    file.permissions = (file.permissions as Record<string, unknown>[]).map((item, index) =>
      index === 0 ? { ...item, revokedAt: "2026-03-01T06:00:00.000Z" } : item,
    );
    const result = parseConfigFile(JSON.stringify(file));

    expect(errorsOf(result)).toEqual([
      "permissions[0]: поле revokedAt не поддерживается у постоянного разрешения",
    ]);
  });

  it("принимает revokedAt раньше начала интервала — положение не проверяется", () => {
    const result = parseConfigFile(
      revokedFile(3, (base) => ({ ...base, revokedAt: "2026-11-01T00:00:00.000Z" })),
    );

    expect(result).toEqual({
      ok: true,
      config: {
        ...seedConfig,
        permissions: seedConfig.permissions.map((permission, index) =>
          index === 2
            ? {
                ...permission,
                validFrom: "2026-12-01T06:00:00.000Z",
                validUntil: "2026-12-01T15:00:00.000Z",
                revokedAt: "2026-11-01T00:00:00.000Z",
              }
            : permission,
        ),
      },
    });
  });

  it("требует канонический UTC-момент для revokedAt", () => {
    for (const [value, field] of [
      ["2026-03-01T09:00", "revokedAt"],
      ["2026-03-01T09:00:00+03:00", "revokedAt"],
      ["2026-02-30T00:00:00.000Z", "revokedAt"],
    ] as const) {
      const result = parseConfigFile(revokedFile(3, (base) => ({ ...base, revokedAt: value })));

      expect(errorsOf(result)).toEqual([`permissions[2]: поле ${field} должно быть моментом UTC`]);
    }
  });

  it("нормализует revokedAt к миллисекундам", () => {
    const result = parseConfigFile(
      revokedFile(3, (base) => ({ ...base, revokedAt: "2026-03-01T06:00:00Z" })),
    );

    expect(result).toEqual({
      ok: true,
      config: {
        ...seedConfig,
        permissions: seedConfig.permissions.map((permission, index) =>
          index === 2
            ? {
                ...permission,
                validFrom: "2026-12-01T06:00:00.000Z",
                validUntil: "2026-12-01T15:00:00.000Z",
                revokedAt: "2026-03-01T06:00:00.000Z",
              }
            : permission,
        ),
      },
    });
  });

  it("круговая проверка версии 3 с отозванным разрешением сохраняет момент", () => {
    const config = {
      ...seedConfig,
      permissions: [
        {
          ...seedConfig.permissions[2],
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          revokedAt: "2026-03-01T06:00:00.000Z",
        },
      ],
    };

    expect(parseConfigFile(exportConfig(config))).toEqual({ ok: true, config });
  });

  it("экспорт без отозванных не содержит поля revokedAt ни в одной записи", () => {
    const file = JSON.parse(exportConfig(seedConfig)) as Record<string, unknown>;

    expect(file.version).toBe(3);
    for (const permission of file.permissions as Record<string, unknown>[]) {
      expect(Object.hasOwn(permission, "revokedAt")).toBe(false);
    }
  });
});
