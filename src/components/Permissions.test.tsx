import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { exportConfig, parseConfigFile } from "../app/config-file";
import { seedConfig } from "../app/seed";
import { STORAGE_KEY } from "../app/storage";
import type { Config } from "../app";
import { App } from "./App";
import { PermissionsPanel } from "./PermissionsPanel";

const renderApp = (timeZone?: string) =>
  render(
    <MantineProvider>
      <App timeZone={timeZone} />
    </MantineProvider>,
  );

const pickAccess = async (user: string, service: string) => {
  const events = userEvent.setup();
  await events.selectOptions(screen.getByTestId("user-select"), user);
  await events.selectOptions(screen.getByTestId("service-select"), service);
};

const upload = async (text: string) => {
  const file = new File([text], "config.json", { type: "application/json" });
  await userEvent.setup().upload(screen.getByTestId("import-input"), file);
};

const uploadAndConfirm = async (text: string) => {
  await upload(text);
  await userEvent.setup().click(await screen.findByTestId("import-confirm"));
};

const configFile = (version: number, permissions: Config["permissions"]): string =>
  JSON.stringify({ version, ...seedConfig, permissions });

const temporaryPermission = (
  id: string,
  subject: Config["permissions"][number]["subject"],
  serviceId: string,
  revokedAt?: string,
): Config["permissions"][number] => ({
  id,
  subject,
  serviceId,
  validFrom: "2026-12-01T06:00:00.000Z",
  validUntil: "2026-12-01T15:00:00.000Z",
  ...(revokedAt !== undefined ? { revokedAt } : {}),
});

describe("отображение срока действия", () => {
  const timedConfig = {
    ...seedConfig,
    permissions: [
      {
        ...seedConfig.permissions[2],
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
      },
    ],
  };

  it("показывает срок временного разрешения в фиксированном поясе", () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(timedConfig));
    renderApp("Europe/Moscow");

    expect(screen.getByTestId("permission-term-p3")).toHaveTextContent(
      "01.12.2026, 09:00 UTC+03:00 — 01.12.2026, 18:00 UTC+03:00 (Europe/Moscow)",
    );
  });

  it("не показывает срок у постоянного разрешения и сохраняет прежний текст", () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(seedConfig));
    renderApp("Europe/Moscow");

    expect(screen.queryByTestId("permission-term-p1")).not.toBeInTheDocument();
    expect(screen.getByTestId("permission-item-p1")).toHaveTextContent("Анна Белова: Учёт");
  });
});

describe("редактирование разрешений", () => {
  it("показывает все разрешения конфигурации", () => {
    renderApp();

    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(seedConfig.permissions.length);
    expect(screen.getByTestId("permission-item-p3")).toHaveTextContent("Борис Каримов");
    expect(screen.getByTestId("permission-item-p3")).toHaveTextContent("Репозиторий");
  });

  it("добавляет разрешение, и расчёт сразу его учитывает", async () => {
    renderApp();
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("permission-subject-select"), "Вера Лисицына");
    await events.selectOptions(screen.getByTestId("permission-service-select"), "Учёт");
    await events.click(screen.getByTestId("permission-add"));
    await pickAccess("Вера Лисицына", "Учёт");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
  });

  it("сообщает о повторной выдаче и не создаёт дубль", async () => {
    renderApp();
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("permission-subject-select"), "Анна Белова");
    await events.selectOptions(screen.getByTestId("permission-service-select"), "Учёт");
    await events.click(screen.getByTestId("permission-add"));

    expect(screen.getByTestId("permission-message")).toHaveTextContent("уже выдано");
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(seedConfig.permissions.length);
  });

  it("отзыв одного разрешения сохраняет независимый источник доступа", async () => {
    renderApp();
    await userEvent.setup().click(screen.getByTestId("permission-remove-p1"));
    await pickAccess("Анна Белова", "Учёт");

    expect(screen.queryByTestId("permission-item-p1")).not.toBeInTheDocument();
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Группа «Бухгалтерия»");
    expect(screen.getByTestId("access-sources")).not.toHaveTextContent("Прямое разрешение");
  });

  it("изменения переживают перезагрузку страницы", async () => {
    const first = renderApp();
    await userEvent.setup().click(screen.getByTestId("permission-remove-p3"));
    first.unmount();
    renderApp();

    expect(screen.queryByTestId("permission-item-p3")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(4);
  });
});

describe("импорт конфигурации", () => {
  const imported = {
    ...seedConfig,
    permissions: [seedConfig.permissions[4]],
  };

  it("заменяет конфигурацию целиком и сохраняет её в браузере", async () => {
    renderApp();
    await uploadAndConfirm(exportConfig(imported));
    await screen.findByTestId("import-status");

    const items = screen.getAllByTestId(/^permission-item-/);
    expect(items).toHaveLength(1);
    expect(within(items[0]).getByText(/Поддержка/)).toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(exportConfig(imported));
  });

  it("отвергает некорректный файл, показывает причину и не меняет конфигурацию", async () => {
    renderApp();
    const broken = JSON.parse(exportConfig(seedConfig));
    broken.permissions[0].serviceId = "vault";
    await upload(JSON.stringify(broken));

    expect(await screen.findByTestId("import-error")).toHaveTextContent(
      "permissions[0]: нет сервиса «vault»",
    );
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(seedConfig.permissions.length);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("после ошибки следующий корректный файл принимается и сообщение об ошибке уходит", async () => {
    renderApp();
    await upload("{oops");
    await screen.findByTestId("import-error");
    await uploadAndConfirm(exportConfig(imported));

    await screen.findByTestId("import-status");
    expect(screen.queryByTestId("import-error")).not.toBeInTheDocument();
  });

  it("принимает файл версии 1 и считает доступ на прошлый и будущий момент", async () => {
    renderApp("Europe/Moscow");
    await uploadAndConfirm(JSON.stringify({ version: 1, ...seedConfig }));

    expect(await screen.findByTestId("import-status")).toHaveTextContent("Конфигурация заменена");
    await pickAccess("Анна Белова", "Учёт");
    for (const moment of ["1990-01-01T00:00", "2100-01-01T00:00"]) {
      fireEvent.change(screen.getByTestId("evaluation-time"), {
        target: { value: moment },
      });
      expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    }
  });

  it("принимает файл версии 2 с временными разрешениями без отзыва: кнопки у временных есть, у постоянных нет", async () => {
    renderApp("Europe/Moscow");
    await uploadAndConfirm(
      configFile(2, [
        temporaryPermission("p3", { type: "user", id: "boris" }, "repository"),
        seedConfig.permissions[0],
      ]),
    );
    await screen.findByTestId("import-status");

    expect(screen.getByTestId("permission-revoke-p3")).toBeInTheDocument();
    expect(screen.queryByTestId("permission-revoke-p1")).not.toBeInTheDocument();
    expect(screen.getByTestId("permission-remove-p3")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("evaluation-time"), {
      target: { value: "2026-12-01T10:00" },
    });
    await pickAccess("Борис Каримов", "Репозиторий");
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
  });

  it("принимает файл версии 3 с отозванным разрешением: термин виден, кнопки отзыва нет", async () => {
    renderApp("Europe/Moscow");
    await uploadAndConfirm(
      configFile(3, [
        temporaryPermission(
          "p3",
          { type: "user", id: "boris" },
          "repository",
          "2026-03-01T06:00:00.000Z",
        ),
      ]),
    );
    await screen.findByTestId("import-status");

    expect(screen.getByTestId("permission-revoked-term-p3")).toHaveTextContent(
      "01.03.2026, 09:00 UTC+03:00 (Europe/Moscow)",
    );
    expect(screen.queryByTestId("permission-revoke-p3")).not.toBeInTheDocument();
    await pickAccess("Борис Каримов", "Репозиторий");
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
  });

  it("отвергает файл версии 2 с собственным ключом revokedAt целиком", async () => {
    renderApp();
    const file = JSON.parse(
      configFile(2, [temporaryPermission("p3", { type: "user", id: "boris" }, "repository")]),
    );
    file.permissions[0].revokedAt = "2026-03-01T06:00:00.000Z";
    await upload(JSON.stringify(file));

    expect(await screen.findByTestId("import-error")).toHaveTextContent(
      "permissions[0]: поле revokedAt не поддерживается в версии 2",
    );
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(seedConfig.permissions.length);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("отвергает файл версии 3 с revokedAt у постоянного разрешения целиком", async () => {
    renderApp();
    const file = JSON.parse(configFile(3, [seedConfig.permissions[0]]));
    file.permissions[0].revokedAt = "2026-03-01T06:00:00.000Z";
    await upload(JSON.stringify(file));

    expect(await screen.findByTestId("import-error")).toHaveTextContent(
      "permissions[0]: поле revokedAt не поддерживается у постоянного разрешения",
    );
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(seedConfig.permissions.length);
  });
});

describe("отзыв временного разрешения в интерфейсе", () => {
  const revokeConfig = {
    ...seedConfig,
    permissions: [
      temporaryPermission("p3", { type: "user", id: "boris" }, "repository"),
      seedConfig.permissions[0],
      seedConfig.permissions[1],
    ],
  };

  it("показывает кнопку отзыва у временного и не показывает у постоянного", () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokeConfig));
    renderApp("Europe/Moscow");

    expect(screen.getByTestId("permission-revoke-p3")).toBeInTheDocument();
    expect(screen.queryByTestId("permission-revoke-p1")).not.toBeInTheDocument();
    expect(screen.getByTestId("permission-remove-p3")).toBeInTheDocument();
  });

  it("оставляет ровно одно пустое поле момента отзыва", () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokeConfig));
    renderApp("Europe/Moscow");

    const fields = screen.getAllByTestId("permission-revoked-at");
    expect(fields).toHaveLength(1);
    expect(fields[0]).toHaveAttribute("type", "datetime-local");
    expect(fields[0]).toHaveValue("");
  });

  it("не показывает термин отзыва у постоянного разрешения даже при заданном revokedAt", () => {
    const defectiveConfig = {
      ...seedConfig,
      permissions: [
        { ...seedConfig.permissions[0], revokedAt: "2026-03-01T06:00:00.000Z" },
        ...seedConfig.permissions.slice(1),
      ],
    };
    render(
      <MantineProvider>
        <PermissionsPanel
          config={defectiveConfig}
          onGrant={() => ({ kind: "granted" })}
          onRevoke={() => ({ kind: "revoked" })}
          onRemove={() => {}}
          timeZone="Europe/Moscow"
        />
      </MantineProvider>,
    );

    expect(screen.queryByTestId("permission-revoke-p1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("permission-revoked-term-p1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("permission-term-p1")).not.toBeInTheDocument();
  });

  it("отзывает моментом из заполненного поля и показывает «Разрешение отозвано»", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokeConfig));
    renderApp("Europe/Moscow");
    const events = userEvent.setup();
    await events.type(screen.getByTestId("permission-revoked-at"), "2026-03-01T09:00");
    await events.click(screen.getByTestId("permission-revoke-p3"));

    expect(screen.getByTestId("permission-message")).toHaveTextContent("Разрешение отозвано");
    expect(screen.getByTestId("permission-item-p3")).toBeInTheDocument();
    expect(screen.queryByTestId("permission-revoke-p3")).not.toBeInTheDocument();
    const parsed = parseConfigFile(localStorage.getItem(STORAGE_KEY) ?? "");
    expect(parsed).toEqual({ ok: true, config: expect.any(Object) });
    const revokedPermission = (parsed as { ok: true; config: Config }).config.permissions.find(
      ({ id }) => id === "p3",
    );
    expect(revokedPermission?.revokedAt).toBe("2026-03-01T06:00:00.000Z");
  });

  it("после отзыва показывает термин отзыва и закрывает доступ с момента отзыва", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      exportConfig({
        ...revokeConfig,
        permissions: revokeConfig.permissions.map((permission) =>
          permission.id === "p3"
            ? { ...permission, revokedAt: "2026-03-01T06:00:00.000Z" }
            : permission,
        ),
      }),
    );
    renderApp("Europe/Moscow");

    expect(screen.getByTestId("permission-revoked-term-p3")).toHaveTextContent(
      "01.03.2026, 09:00 UTC+03:00 (Europe/Moscow)",
    );
    expect(screen.queryByTestId("permission-revoke-p3")).not.toBeInTheDocument();
    expect(screen.getByTestId("permission-term-p3")).toBeInTheDocument();
    await pickAccess("Борис Каримов", "Репозиторий");
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });

  it("пустое поле при пустом evaluation-time даёт «Укажите момент расчёта» и не меняет конфигурацию", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokeConfig));
    renderApp("Europe/Moscow");
    const events = userEvent.setup();
    await events.click(screen.getByTestId("evaluation-time"));
    await events.clear(screen.getByTestId("evaluation-time"));
    const before = localStorage.getItem(STORAGE_KEY);

    await events.click(screen.getByTestId("permission-revoke-p3"));

    expect(screen.getByTestId("permission-message")).toHaveTextContent("Укажите момент расчёта");
    expect(localStorage.getItem(STORAGE_KEY)).toBe(before);
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(
      revokeConfig.permissions.length,
    );
  });

  it("повторный отзыв через интерфейс невозможен: кнопки у отозванного нет", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      exportConfig({
        ...revokeConfig,
        permissions: revokeConfig.permissions.map((permission) =>
          permission.id === "p3"
            ? { ...permission, revokedAt: "2026-03-01T06:00:00.000Z" }
            : permission,
        ),
      }),
    );
    renderApp("Europe/Moscow");

    expect(screen.queryByTestId("permission-revoke-p3")).not.toBeInTheDocument();
  });

  it("пишет момент, переданный в поле, и не сбрасывает поле после отзыва", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokeConfig));
    renderApp("Europe/Moscow");
    const events = userEvent.setup();
    await events.type(screen.getByTestId("permission-revoked-at"), "2026-03-01T10:00");
    await events.click(screen.getByTestId("permission-revoke-p3"));

    expect(screen.getByTestId("permission-revoked-at")).toHaveValue("2026-03-01T10:00");
    const parsed = parseConfigFile(localStorage.getItem(STORAGE_KEY) ?? "");
    expect(parsed).toEqual({ ok: true, config: expect.any(Object) });
    const storedPermission = (parsed as { ok: true; config: Config }).config.permissions.find(
      ({ id }) => id === "p3",
    );
    expect(storedPermission?.revokedAt).toBe("2026-03-01T07:00:00.000Z");
  });
});

describe("экспорт конфигурации с отзывом", () => {
  it("экспорт без отозванных не содержит поля revokedAt, версия файла 3", () => {
    const file = JSON.parse(exportConfig(seedConfig));

    expect(file.version).toBe(3);
    for (const permission of file.permissions) {
      expect(Object.hasOwn(permission, "revokedAt")).toBe(false);
    }
  });

  it("экспорт с отозванным разрешением содержит канонический момент", () => {
    const config = {
      ...seedConfig,
      permissions: [
        temporaryPermission(
          "p3",
          { type: "user", id: "boris" },
          "repository",
          "2026-03-01T06:00:00.000Z",
        ),
      ],
    };
    const file = JSON.parse(exportConfig(config));

    expect(file.version).toBe(3);
    expect(file.permissions[0].revokedAt).toBe("2026-03-01T06:00:00.000Z");
    expect(parseConfigFile(exportConfig(config))).toEqual({ ok: true, config });
  });
});

describe("экспорт конфигурации", () => {
  it("отдаёт текущую конфигурацию для скачивания в формате файла импорта", async () => {
    renderApp();
    await userEvent.setup().click(screen.getByTestId("permission-remove-p5"));

    const href = screen.getByTestId("export-link").getAttribute("href") ?? "";
    const expected = {
      ...seedConfig,
      permissions: seedConfig.permissions.slice(0, 4),
    };
    expect(decodeURIComponent(href)).toBe(
      `data:application/json;charset=utf-8,${exportConfig(expected)}`,
    );
    expect(screen.getByTestId("export-link")).toHaveAttribute(
      "download",
      "access-policy-config.json",
    );
  });
});

describe("предпросмотр файлов прежних версий", () => {
  it("файл версии 1 сначала показывает предпросмотр, затем применяется", async () => {
    renderApp("Europe/Moscow");
    const before = screen.getAllByTestId(/^permission-item-/).length;

    await upload(JSON.stringify({ version: 1, ...seedConfig }));
    await screen.findByTestId("import-preview");

    expect(screen.queryByTestId("import-status")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(before);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    await userEvent.setup().click(screen.getByTestId("import-confirm"));

    expect(await screen.findByTestId("import-status")).toHaveTextContent("Конфигурация заменена");
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
  });

  it("файл версии 2 с совпадающим отзывом показывает kept и не сбрасывает момент", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      exportConfig({
        ...seedConfig,
        permissions: [
          temporaryPermission(
            "p3",
            { type: "user", id: "boris" },
            "repository",
            "2026-12-01T09:00:00.000Z",
          ),
        ],
      }),
    );
    renderApp("Europe/Moscow");
    fireEvent.change(screen.getByTestId("evaluation-time"), {
      target: { value: "2026-12-01T10:00" },
    });

    await upload(
      configFile(2, [temporaryPermission("p3", { type: "user", id: "boris" }, "repository")]),
    );
    await screen.findByTestId("import-preview-kept-p3");

    expect(screen.getByTestId("evaluation-time")).toHaveValue("2026-12-01T10:00");
    await userEvent.setup().click(screen.getByTestId("import-confirm"));

    expect(screen.getByTestId("import-corrections")).toHaveTextContent(
      "Борис Каримов: «Репозиторий», отзыв 01.12.2026, 12:00 UTC+03:00 (Europe/Moscow)",
    );
    expect(screen.queryByTestId("permission-revoke-p3")).not.toBeInTheDocument();
  });
});
