import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { App } from "./App";

// Диагностика инцидента после релиза access-explanation.
// Сценарий полностью повторяет ручное воспроизведение: выдать временное разрешение,
// экспортировать конфигурацию, отозвать разрешение, импортировать старый файл.

const MOSCOW = "Europe/Moscow";

type ExportedPermission = {
  id: string;
  subject: { type: "user" | "group"; id: string };
  serviceId: string;
  validFrom?: string;
  validUntil?: string;
  revokedAt?: string;
};

type ExportedConfig = {
  version: number;
  permissions: ExportedPermission[];
};

const renderApp = () =>
  render(
    <MantineProvider>
      <App timeZone={MOSCOW} />
    </MantineProvider>,
  );

const setEvaluationTime = (value: string) => {
  fireEvent.change(screen.getByTestId("evaluation-time"), { target: { value } });
};

// Кнопка экспорта — ссылка с data URL. Читаем ровно тот текст, который получил бы файл.
const exportText = (): string => {
  const href = screen.getByTestId("export-link").getAttribute("href") ?? "";
  const prefix = "data:application/json;charset=utf-8,";
  return decodeURIComponent(href.slice(prefix.length));
};

const upload = async (text: string) => {
  const file = new File([text], "access-policy-config.json", { type: "application/json" });
  await userEvent.setup().upload(screen.getByTestId("import-input"), file);
};

const confirmImport = async () => {
  await userEvent.setup().click(await screen.findByTestId("import-confirm"));
  await screen.findByTestId("import-status");
};

const pickAnnaAndRepository = async () => {
  const events = userEvent.setup();
  await events.selectOptions(screen.getByTestId("user-select"), "Анна Белова");
  await events.selectOptions(screen.getByTestId("service-select"), "Репозиторий");
};

describe("импорт старой конфигурации после отзыва", () => {
  it("не возвращает доступ, отозванный после экспорта", async () => {
    renderApp();
    const events = userEvent.setup();

    // 1-2. Анна и «Репозиторий»: доступа нет, выдаём временное разрешение 02.12.2026 09:00–18:00.
    await pickAnnaAndRepository();
    setEvaluationTime("2026-12-02T11:00");
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");

    await events.selectOptions(screen.getByTestId("permission-subject-select"), "Анна Белова");
    await events.selectOptions(screen.getByTestId("permission-service-select"), "Репозиторий");
    fireEvent.change(screen.getByTestId("permission-starts-at"), {
      target: { value: "2026-12-02T09:00" },
    });
    fireEvent.change(screen.getByTestId("permission-expires-at"), {
      target: { value: "2026-12-02T18:00" },
    });
    await events.click(screen.getByTestId("permission-add"));
    expect(screen.getByTestId("permission-message")).toHaveTextContent("Разрешение выдано");

    const grantedFile = JSON.parse(exportText()) as ExportedConfig;
    const permissionId = grantedFile.permissions.find(
      (permission) =>
        permission.subject.type === "user" &&
        permission.subject.id === "anna" &&
        permission.serviceId === "repository",
    )?.id;
    expect(permissionId).toBeDefined();
    if (permissionId === undefined) {
      return;
    }

    // 3. На 11:00 доступ есть.
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Прямое разрешение");

    // 4. Экспортируем конфигурацию до отзыва.
    const snapshot = exportText();
    const snapshotFile = JSON.parse(snapshot) as ExportedConfig;
    expect(
      snapshotFile.permissions.find((permission) => permission.id === permissionId)?.revokedAt,
    ).toBeUndefined();

    // 5. Отзываем разрешение на 12:00.
    fireEvent.change(screen.getByTestId("permission-revoked-at"), {
      target: { value: "2026-12-02T12:00" },
    });
    await events.click(screen.getByTestId(`permission-revoke-${permissionId}`));
    expect(screen.getByTestId("permission-message")).toHaveTextContent("Разрешение отозвано");

    // 6. На 13:00 доступа нет, объяснение называет разрешение отозванным.
    setEvaluationTime("2026-12-02T13:00");
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
    expect(screen.getByTestId(`explanation-item-${permissionId}`)).toHaveAttribute(
      "data-status",
      "revoked",
    );

    // 7. Импортируем файл, экспортированный до отзыва.
    await upload(snapshot);
    expect(await screen.findByTestId(`import-preview-kept-${permissionId}`)).toBeInTheDocument();
    expect(screen.queryByTestId("import-status")).not.toBeInTheDocument();
    await confirmImport();

    // 8. Импорт старого снимка не отменяет уже выполненный отзыв.
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
    expect(screen.getByTestId(`explanation-item-${permissionId}`)).toHaveAttribute(
      "data-status",
      "revoked",
    );
  });
});
