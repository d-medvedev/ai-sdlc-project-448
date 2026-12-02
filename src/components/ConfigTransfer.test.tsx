import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ConfigTransfer } from "./ConfigTransfer";
import { exportConfig, parseConfigFile } from "../app/config-file";
import { useSimulator } from "../app";
import { seedConfig } from "../app/seed";
import { STORAGE_KEY } from "../app/storage";
import type { Config } from "../app";

const Harness = () => {
  const simulator = useSimulator("Europe/Moscow");
  const access = simulator.checkAccess("anna", "ledger");
  const answer = "error" in access ? access.error : access.granted ? "Доступ есть" : "Доступа нет";
  return (
    <>
      <div data-testid="access-result">{answer}</div>
      <div data-testid="export-text">{simulator.exportJson()}</div>
      <button
        data-testid="grant-vera-ledger"
        onClick={() => simulator.grantPermission({ type: "user", id: "vera" }, "ledger")}
      >
        Выдать
      </button>
      <ConfigTransfer
        exportJson={simulator.exportJson}
        importState={simulator.importState}
        importPreview={simulator.importPreview}
        onBeginImport={simulator.beginImportSelection}
        onPrepareImport={simulator.prepareImport}
        onConfirmImport={simulator.confirmImport}
        onCancelImport={simulator.cancelImport}
      />
    </>
  );
};

const renderHarness = () =>
  render(
    <MantineProvider>
      <Harness />
    </MantineProvider>,
  );

const fileOf = (text: string, gate?: Promise<void>): File => {
  const file = new File([text], "config.json", { type: "application/json" });
  if (gate !== undefined) {
    Object.defineProperty(file, "text", { value: () => gate.then(() => text) });
  }
  return file;
};

const upload = async (text: string) => {
  fireEvent.change(screen.getByTestId("import-input"), { target: { files: [fileOf(text)] } });
};

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const fileWithPermissions = (permissions: Config["permissions"]): Config => ({
  ...seedConfig,
  permissions,
});

const annaRepository = (id: string): Config["permissions"][number] => ({
  id,
  subject: { type: "user", id: "anna" },
  serviceId: "repository",
  validFrom: "2026-12-02T06:00:00.000Z",
  validUntil: "2026-12-02T15:00:00.000Z",
});

describe("предпросмотр импорта", () => {
  it("AC01/AC06: показывает предпросмотр и не меняет данные до подтверждения", async () => {
    renderHarness();
    const accessBefore = screen.getByTestId("access-result").textContent;
    const exportBefore = screen.getByTestId("export-text").textContent;
    const storageBefore = localStorage.getItem(STORAGE_KEY);

    await upload(exportConfig(seedConfig));
    await screen.findByTestId("import-preview");

    expect(screen.getByTestId("import-confirm")).toBeInTheDocument();
    expect(screen.getByTestId("import-cancel")).toBeInTheDocument();
    expect(screen.queryByTestId("import-status")).not.toBeInTheDocument();
    expect(screen.getByTestId("access-result").textContent).toBe(accessBefore);
    expect(screen.getByTestId("export-text").textContent).toBe(exportBefore);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(storageBefore);
  });

  it("показывает added, removed и changed в стабильном порядке с готовыми текстами", async () => {
    renderHarness();
    const incoming = {
      ...seedConfig,
      permissions: [
        ...seedConfig.permissions
          .filter(({ id }) => id !== "p5")
          .map((permission) =>
            permission.id === "p3" ? { ...permission, serviceId: "mail" } : permission,
          ),
        { id: "p6", subject: { type: "user" as const, id: "anna" }, serviceId: "mail" },
      ],
    };

    await upload(exportConfig(incoming));
    await screen.findByTestId("import-preview-added-p6");

    const added = screen.getByTestId("import-preview-added-p6");
    const removed = screen.getByTestId("import-preview-removed-p5");
    const changed = screen.getByTestId("import-preview-changed-p3");

    expect(added).toHaveTextContent("Добавится: Анна Белова: «Почта»");
    expect(removed).toHaveTextContent("Исчезнет: Группа «Поддержка»: «Почта»");
    expect(changed).toHaveTextContent("Изменится: Борис Каримов: «Почта» — сервис");
    expect(added.compareDocumentPosition(removed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      removed.compareDocumentPosition(changed) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("коллизия id показывает kept и changed одновременно", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      exportConfig(
        fileWithPermissions([
          { ...annaRepository("p7"), revokedAt: "2026-12-02T09:00:00.000Z" },
          { id: "p9", subject: { type: "user", id: "boris" }, serviceId: "mail" },
        ]),
      ),
    );
    renderHarness();

    await upload(exportConfig(fileWithPermissions([annaRepository("p9")])));
    await screen.findByTestId("import-preview-kept-p9");

    expect(screen.getByTestId("import-preview-changed-p9")).toHaveTextContent(
      "Изменится: Анна Белова: «Репозиторий»",
    );
    expect(screen.getByTestId("import-preview-kept-p9")).toHaveTextContent("Сохранён отзыв");
    expect(screen.queryByTestId("import-preview-removed-p7")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-preview-added-p9")).not.toBeInTheDocument();
  });

  it("AC05: идентичный файл показывает пустой предпросмотр и доступное подтверждение", async () => {
    renderHarness();

    await upload(exportConfig(seedConfig));
    await screen.findByTestId("import-preview-empty");

    expect(screen.queryAllByTestId(/^import-preview-(added|removed|changed|kept)-/)).toHaveLength(
      0,
    );
    expect(screen.getByTestId("import-confirm")).toBeEnabled();
  });

  it("показывает сводки сущностей без построчных идентификаторов", async () => {
    renderHarness();
    const incoming: Config = {
      ...seedConfig,
      users: seedConfig.users.map((user) =>
        user.id === "anna" ? { ...user, groupIds: ["support"] } : user,
      ),
      services: seedConfig.services.map((service) =>
        service.id === "mail" ? { ...service, name: "Почта 2" } : service,
      ),
    };

    await upload(exportConfig(incoming));
    await screen.findByTestId("import-preview-users");

    expect(screen.getByTestId("import-preview-users")).toHaveTextContent("Анна Белова");
    expect(screen.getByTestId("import-preview-users")).toHaveTextContent("состав групп");
    expect(screen.getByTestId("import-preview-services")).toHaveTextContent("Почта → Почта 2");
    expect(screen.queryByTestId("import-preview-groups")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-preview-user-anna")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-preview-empty")).not.toBeInTheDocument();
  });

  it("печатает имена сущностей без внутренних идентификаторов", async () => {
    renderHarness();
    const incoming: Config = {
      ...seedConfig,
      users: seedConfig.users.map((user) =>
        user.id === "boris" ? { ...user, groupIds: [] } : user,
      ),
      groups: [
        seedConfig.groups[0],
        { ...seedConfig.groups[1], name: "Разработка 2" },
        { id: "finance", name: "Финансы" },
      ],
      permissions: seedConfig.permissions.filter(({ id }) => id !== "p5"),
    };

    await upload(exportConfig(incoming));
    await screen.findByTestId("import-preview-groups");

    expect(screen.getByTestId("import-preview-groups")).toHaveTextContent(
      "Группы: добавлено — Финансы; удалено — Поддержка; изменено — Разработка → Разработка 2",
    );
    expect(screen.getByTestId("import-preview-users")).toHaveTextContent(
      "Пользователи: изменено — Борис Каримов (состав групп)",
    );
    expect(screen.getByTestId("import-preview-groups").textContent).not.toMatch(
      /support|development|finance/,
    );
  });

  it("ошибочный файл очищает предпросмотр, следующий корректный убирает ошибку", async () => {
    renderHarness();
    await upload(exportConfig(fileWithPermissions([seedConfig.permissions[4]])));
    await screen.findByTestId("import-preview");

    await upload("{oops");
    await screen.findByTestId("import-error");

    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-confirm")).not.toBeInTheDocument();

    await upload(exportConfig(fileWithPermissions([seedConfig.permissions[4]])));
    await screen.findByTestId("import-preview");

    expect(screen.queryByTestId("import-error")).not.toBeInTheDocument();
  });
});

describe("последний выбор файла", () => {
  it("во время чтения нового файла старый предпросмотр скрыт и подтверждение недоступно", async () => {
    renderHarness();
    await upload(exportConfig(fileWithPermissions([seedConfig.permissions[4]])));
    await screen.findByTestId("import-preview-removed-p1");

    const pending = deferred();
    fireEvent.change(screen.getByTestId("import-input"), {
      target: { files: [fileOf(exportConfig(seedConfig), pending.promise)] },
    });

    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-confirm")).not.toBeInTheDocument();

    pending.resolve();
    await screen.findByTestId("import-preview-empty");
    await userEvent.setup().click(screen.getByTestId("import-confirm"));
    expect(screen.getByTestId("export-text").textContent).toBe(exportConfig(seedConfig));
  });

  it("медленное чтение A не перезаписывает более новый выбор B", async () => {
    renderHarness();
    const slow = deferred();
    fireEvent.change(screen.getByTestId("import-input"), {
      target: {
        files: [
          fileOf(exportConfig(fileWithPermissions([seedConfig.permissions[4]])), slow.promise),
        ],
      },
    });

    const newer = {
      ...seedConfig,
      permissions: seedConfig.permissions.map((permission) =>
        permission.id === "p3" ? { ...permission, serviceId: "mail" } : permission,
      ),
    };
    await upload(exportConfig(newer));
    await screen.findByTestId("import-preview-changed-p3");

    slow.resolve();
    await waitFor(() => {
      expect(screen.queryByTestId("import-preview-removed-p1")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("import-preview-changed-p3")).toBeInTheDocument();

    await userEvent.setup().click(screen.getByTestId("import-confirm"));
    expect(screen.getByTestId("export-text").textContent).toBe(exportConfig(newer));
  });
});

describe("подтверждение и отмена", () => {
  it("AC08: подтверждение показывает статус и применяет файл", async () => {
    renderHarness();
    const incoming = fileWithPermissions([seedConfig.permissions[4]]);
    await upload(exportConfig(incoming));
    await screen.findByTestId("import-preview");

    await userEvent.setup().click(screen.getByTestId("import-confirm"));

    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();
    expect(screen.getByTestId("import-status")).toHaveTextContent("Конфигурация заменена");
    expect(screen.getByTestId("export-text").textContent).toBe(exportConfig(incoming));
    expect(localStorage.getItem(STORAGE_KEY)).toBe(exportConfig(incoming));
  });

  it("AC08: после подтверждения с сохранённым отзывом показывает поправки", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      exportConfig(
        fileWithPermissions([{ ...annaRepository("p7"), revokedAt: "2026-12-02T09:00:00.000Z" }]),
      ),
    );
    renderHarness();

    await upload(exportConfig(fileWithPermissions([annaRepository("p9")])));
    await screen.findByTestId("import-preview-kept-p9");
    await userEvent.setup().click(screen.getByTestId("import-confirm"));

    expect(screen.getByTestId("import-status")).toBeInTheDocument();
    expect(screen.getByTestId("import-corrections")).toHaveTextContent(
      "Анна Белова: «Репозиторий», отзыв 02.12.2026, 12:00 UTC+03:00 (Europe/Moscow)",
    );
  });

  it("AC09: отмена скрывает предпросмотр и статус, не откатывая выдачу", async () => {
    renderHarness();
    await upload(exportConfig(fileWithPermissions([seedConfig.permissions[4]])));
    await screen.findByTestId("import-preview");
    await userEvent.setup().click(screen.getByTestId("grant-vera-ledger"));
    const afterGrant = localStorage.getItem(STORAGE_KEY);

    await userEvent.setup().click(screen.getByTestId("import-cancel"));

    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-status")).not.toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(afterGrant);
    const saved = parseConfigFile(localStorage.getItem(STORAGE_KEY) ?? "");
    expect(saved.ok && saved.config.permissions).toContainEqual(
      expect.objectContaining({ subject: { type: "user", id: "vera" }, serviceId: "ledger" }),
    );
  });

  it("показывает уведомление об изменении текущей конфигурации", async () => {
    renderHarness();
    await upload(exportConfig(fileWithPermissions([seedConfig.permissions[4]])));
    await screen.findByTestId("import-preview-removed-p1");

    await userEvent.setup().click(screen.getByTestId("grant-vera-ledger"));

    expect(screen.getByTestId("import-preview-current-changed")).toBeInTheDocument();
    expect(screen.getByTestId("import-preview-removed-p1")).toBeInTheDocument();
  });
});

describe("идентификаторы", () => {
  it("сохраняет прежние data-testid", async () => {
    renderHarness();

    expect(screen.getByTestId("import-input")).toBeInTheDocument();
    expect(screen.getByTestId("export-link")).toBeInTheDocument();

    await upload(exportConfig(seedConfig));
    await screen.findByTestId("import-preview");

    for (const testId of [
      "import-input",
      "import-preview",
      "import-confirm",
      "import-cancel",
      "export-link",
    ]) {
      expect(screen.getByTestId(testId)).toBeInTheDocument();
    }
    expect(
      within(screen.getByTestId("import-preview")).getByText("Предпросмотр импорта"),
    ).toBeInTheDocument();
  });
});
