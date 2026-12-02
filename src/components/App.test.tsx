import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { exportConfig } from "../app/config-file";
import { seedConfig } from "../app/seed";
import { STORAGE_KEY } from "../app/storage";
import { formatLocalDateTime } from "../app/time";
import type { Config, Permission } from "../app";
import { App } from "./App";

const renderApp = (timeZone?: string) =>
  render(
    <MantineProvider>
      <App timeZone={timeZone} />
    </MantineProvider>,
  );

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

const renderWithTimedPermission = () => {
  localStorage.setItem(STORAGE_KEY, exportConfig(timedConfig));
  renderApp();
};

const localTimeOf = (iso: string): string =>
  formatLocalDateTime(new Date(iso), Intl.DateTimeFormat().resolvedOptions().timeZone);

const MOSCOW = "Europe/Moscow";
const moscowMoment = (iso: string): string => formatLocalDateTime(new Date(iso), MOSCOW);
const setMoment = (iso: string) => {
  fireEvent.change(screen.getByTestId("evaluation-time"), {
    target: { value: moscowMoment(iso) },
  });
};
const renderMoscowWith = (config: Config) => {
  localStorage.setItem(STORAGE_KEY, exportConfig(config));
  renderApp(MOSCOW);
};

const upload = async (text: string) => {
  const file = new File([text], "config.json", { type: "application/json" });
  await userEvent.setup().upload(screen.getByTestId("import-input"), file);
};

const uploadRawOops = async () => {
  const file = new File(["{oops"], "config.json", { type: "application/json" });
  await userEvent.setup().upload(screen.getByTestId("import-input"), file);
};

const uploadAndConfirm = async (text: string) => {
  await upload(text);
  await userEvent.setup().click(await screen.findByTestId("import-confirm"));
};

const pick = async (user: string, service: string) => {
  const events = userEvent.setup();
  await events.selectOptions(screen.getByTestId("user-select"), user);
  await events.selectOptions(screen.getByTestId("service-select"), service);
};

const optionLabels = (testId: string): string[] =>
  within(screen.getByTestId(testId))
    .getAllByRole("option")
    .map((option) => option.textContent ?? "");

const order = (first: string, second: string): boolean =>
  Boolean(
    screen.getByTestId(first).compareDocumentPosition(screen.getByTestId(second)) &
    Node.DOCUMENT_POSITION_FOLLOWING,
  );

describe("экран расчёта доступа", () => {
  it("предлагает выбрать сотрудника и сервис до расчёта", () => {
    renderApp();

    expect(screen.getByTestId("access-result")).toHaveTextContent("Выберите сотрудника и сервис");
  });
  it("показывает доступ по прямому разрешению", async () => {
    renderApp();
    await pick("Борис Каримов", "Репозиторий");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Прямое разрешение");
  });

  it("показывает доступ по разрешению группы", async () => {
    renderApp();
    await pick("Вера Лисицына", "Репозиторий");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Группа «Разработка»");
  });

  it("показывает прямой и групповой источники вместе", async () => {
    renderApp();
    await pick("Анна Белова", "Учёт");

    expect(screen.getByTestId("access-sources")).toHaveTextContent("Прямое разрешение");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Группа «Бухгалтерия»");
  });

  it("сообщает об отсутствии доступа", async () => {
    renderApp();
    await pick("Вера Лисицына", "Учёт");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });
});

describe("фильтр по группам", () => {
  it("по умолчанию показывает «Все группы» и всех сотрудников", () => {
    renderApp();

    expect(screen.getByTestId("group-filter")).toHaveValue("");
    expect(optionLabels("group-filter")).toEqual([
      "Все группы",
      "Бухгалтерия",
      "Разработка",
      "Поддержка",
    ]);
    expect(optionLabels("user-select")).toEqual([
      "Не выбран",
      "Анна Белова",
      "Борис Каримов",
      "Вера Лисицына",
    ]);
  });

  it("ставит группу перед сотрудником, а сотрудника перед сервисом", () => {
    renderApp();

    expect(order("group-filter", "user-select")).toBe(true);
    expect(order("user-select", "service-select")).toBe(true);
  });

  it("сужает список сотрудников до участников выбранной группы", async () => {
    renderApp();
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("group-filter"), "Разработка");

    expect(optionLabels("user-select")).toEqual(["Не выбран", "Вера Лисицына"]);
  });

  it("при возврате ко всем группам снова показывает всех сотрудников", async () => {
    renderApp();
    const events = userEvent.setup();
    const groupFilter = screen.getByTestId("group-filter");
    await events.selectOptions(groupFilter, "Разработка");
    await events.selectOptions(groupFilter, "Все группы");

    expect(groupFilter).toHaveValue("");
    expect(optionLabels("user-select")).toEqual([
      "Не выбран",
      "Анна Белова",
      "Борис Каримов",
      "Вера Лисицына",
    ]);
  });

  it("сохраняет сотрудника, входящего в новую группу", async () => {
    renderApp();
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("user-select"), "Борис Каримов");
    await events.selectOptions(screen.getByTestId("group-filter"), "Поддержка");

    expect(screen.getByTestId("user-select")).toHaveValue("boris");
  });

  it("сбрасывает сотрудника, не входящего в новую группу", async () => {
    renderApp();
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("user-select"), "Борис Каримов");
    await events.selectOptions(screen.getByTestId("group-filter"), "Бухгалтерия");

    expect(screen.getByTestId("user-select")).toHaveValue("");
    expect(optionLabels("user-select")).toEqual(["Не выбран", "Анна Белова"]);
  });

  it("не восстанавливает сброшенного сотрудника при возврате ко всем группам", async () => {
    renderApp();
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("user-select"), "Борис Каримов");
    const groupFilter = screen.getByTestId("group-filter");
    await events.selectOptions(groupFilter, "Бухгалтерия");
    await events.selectOptions(groupFilter, "Все группы");

    expect(screen.getByTestId("user-select")).toHaveValue("");
    expect(optionLabels("user-select")).toContain("Борис Каримов");
  });

  it("после сброса снова предлагает выбрать сотрудника и сервис", async () => {
    renderApp();
    await pick("Борис Каримов", "Репозиторий");
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");

    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("group-filter"), "Бухгалтерия");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Выберите сотрудника и сервис");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });

  it("не меняет результат и источники доступа для сохранённого сотрудника", async () => {
    renderApp();
    await pick("Анна Белова", "Учёт");
    const resultBefore = screen.getByTestId("access-result").textContent;
    const sourcesBefore = screen.getByTestId("access-sources").textContent;

    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("group-filter"), "Бухгалтерия");

    expect(screen.getByTestId("user-select")).toHaveValue("anna");
    expect(screen.getByTestId("access-result").textContent).toBe(resultBefore);
    expect(screen.getByTestId("access-sources").textContent).toBe(sourcesBefore);
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Прямое разрешение");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Группа «Бухгалтерия»");
  });

  it("сохраняет data-testid списков и результата", async () => {
    renderApp();

    expect(screen.getByTestId("group-filter")).toBeInTheDocument();
    expect(screen.getByTestId("user-select")).toBeInTheDocument();
    expect(screen.getByTestId("service-select")).toBeInTheDocument();
    expect(screen.getByTestId("access-result")).toBeInTheDocument();

    await pick("Анна Белова", "Учёт");
    expect(screen.getByTestId("access-sources")).toBeInTheDocument();
  });
});

describe("момент расчёта", () => {
  it("показывает evaluation-time в формате datetime-local и заполняет его по умолчанию", () => {
    renderApp();

    const input = screen.getByTestId("evaluation-time");

    expect(input).toHaveAttribute("type", "datetime-local");
    expect(input).toHaveValue(localTimeOf(new Date().toISOString()));
  });

  it("пересчитывает доступ при смене момента без перезагрузки", async () => {
    renderWithTimedPermission();
    await pick("Борис Каримов", "Репозиторий");
    const input = screen.getByTestId("evaluation-time");

    fireEvent.change(input, { target: { value: localTimeOf("2026-12-01T10:00:00.000Z") } });
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: localTimeOf("2026-12-01T20:00:00.000Z") } });
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });

  it("сохраняет момент при смене сотрудника, сервиса и группы", async () => {
    renderApp();
    const input = screen.getByTestId("evaluation-time");
    fireEvent.change(input, { target: { value: "2026-12-01T10:00" } });

    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("user-select"), "Анна Белова");
    await events.selectOptions(screen.getByTestId("service-select"), "Учёт");
    await events.selectOptions(screen.getByTestId("group-filter"), "Бухгалтерия");

    expect(input).toHaveValue("2026-12-01T10:00");
  });

  it("сохраняет момент после успешного импорта", async () => {
    renderApp();
    const input = screen.getByTestId("evaluation-time");
    fireEvent.change(input, { target: { value: "2026-12-01T10:00" } });

    await uploadAndConfirm(exportConfig(seedConfig));
    await screen.findByTestId("import-status");

    expect(input).toHaveValue("2026-12-01T10:00");
  });

  it("при очистке поля показывает ошибку и скрывает источники", async () => {
    renderApp();
    await pick("Анна Белова", "Учёт");
    expect(screen.getByTestId("access-sources")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("evaluation-time"), { target: { value: "" } });

    expect(screen.getByTestId("access-result")).toHaveTextContent("Укажите момент расчёта");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });
});

describe("форма выдачи с интервалом", () => {
  const fillGrant = async (subject: string, service: string) => {
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("permission-subject-select"), subject);
    await events.selectOptions(screen.getByTestId("permission-service-select"), service);
    return events;
  };

  it("показывает поля начала и окончания интервала", () => {
    renderApp();

    expect(screen.getByTestId("permission-starts-at")).toHaveAttribute("type", "datetime-local");
    expect(screen.getByTestId("permission-expires-at")).toHaveAttribute("type", "datetime-local");
  });

  it("выдаёт временное разрешение с интервалом", async () => {
    renderApp();
    const events = await fillGrant("Вера Лисицына", "Учёт");
    fireEvent.change(screen.getByTestId("permission-starts-at"), {
      target: { value: localTimeOf("2026-12-01T10:00:00.000Z") },
    });
    fireEvent.change(screen.getByTestId("permission-expires-at"), {
      target: { value: localTimeOf("2026-12-01T20:00:00.000Z") },
    });
    await events.click(screen.getByTestId("permission-add"));

    expect(screen.getByTestId("permission-message")).toHaveTextContent("Разрешение выдано");
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(
      seedConfig.permissions.length + 1,
    );
  });

  it("выдаёт постоянное разрешение при пустых полях", async () => {
    renderApp();
    const events = await fillGrant("Вера Лисицына", "Учёт");
    await events.click(screen.getByTestId("permission-add"));

    expect(screen.getByTestId("permission-message")).toHaveTextContent("Разрешение выдано");
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(
      seedConfig.permissions.length + 1,
    );
  });

  it("отклоняет одну границу, равные и обратные границы без изменения числа разрешений", async () => {
    const cases = [
      {
        startsAt: localTimeOf("2026-12-01T10:00:00.000Z"),
        expiresAt: "",
        message: "Заполните обе границы или оставьте обе пустыми",
      },
      {
        startsAt: localTimeOf("2026-12-01T10:00:00.000Z"),
        expiresAt: localTimeOf("2026-12-01T10:00:00.000Z"),
        message: "Начало должно быть раньше окончания",
      },
      {
        startsAt: localTimeOf("2026-12-01T20:00:00.000Z"),
        expiresAt: localTimeOf("2026-12-01T10:00:00.000Z"),
        message: "Начало должно быть раньше окончания",
      },
    ];

    for (const item of cases) {
      const { unmount } = renderApp();
      const events = await fillGrant("Вера Лисицына", "Учёт");
      fireEvent.change(screen.getByTestId("permission-starts-at"), {
        target: { value: item.startsAt },
      });
      fireEvent.change(screen.getByTestId("permission-expires-at"), {
        target: { value: item.expiresAt },
      });
      await events.click(screen.getByTestId("permission-add"));

      expect(screen.getByTestId("permission-message")).toHaveTextContent(item.message);
      expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(
        seedConfig.permissions.length,
      );
      unmount();
    }
  });

  it("отклоняет время в пропущенном и повторяющемся часе", async () => {
    const cases = [
      {
        startsAt: "2026-03-29T02:30",
        expiresAt: "2026-03-29T12:00",
        message: "Такого времени не существует",
      },
      {
        startsAt: "2026-10-25T02:30",
        expiresAt: "2026-10-25T12:00",
        message: "Это время неоднозначно",
      },
    ];

    for (const item of cases) {
      const { unmount } = renderApp("Europe/Berlin");
      const events = await fillGrant("Вера Лисицына", "Учёт");
      fireEvent.change(screen.getByTestId("permission-starts-at"), {
        target: { value: item.startsAt },
      });
      fireEvent.change(screen.getByTestId("permission-expires-at"), {
        target: { value: item.expiresAt },
      });
      await events.click(screen.getByTestId("permission-add"));

      expect(screen.getByTestId("permission-message")).toHaveTextContent(item.message);
      expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(
        seedConfig.permissions.length,
      );
      unmount();
    }
  });
});

describe("дубликаты разрешений", () => {
  const fillInterval = (startsAt: string, expiresAt: string) => {
    fireEvent.change(screen.getByTestId("permission-starts-at"), {
      target: { value: localTimeOf(startsAt) },
    });
    fireEvent.change(screen.getByTestId("permission-expires-at"), {
      target: { value: localTimeOf(expiresAt) },
    });
  };

  it("выдаёт временное разрешение рядом с постоянным", async () => {
    renderApp();
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("permission-subject-select"), "Анна Белова");
    await events.selectOptions(screen.getByTestId("permission-service-select"), "Учёт");
    fillInterval("2026-12-01T10:00:00.000Z", "2026-12-01T20:00:00.000Z");
    await events.click(screen.getByTestId("permission-add"));

    expect(screen.getByTestId("permission-message")).toHaveTextContent("Разрешение выдано");
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(
      seedConfig.permissions.length + 1,
    );
  });

  it("сообщает о повторе идентичного временного разрешения", async () => {
    renderApp();
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("permission-subject-select"), "Вера Лисицына");
    await events.selectOptions(screen.getByTestId("permission-service-select"), "Учёт");
    fillInterval("2026-12-01T10:00:00.000Z", "2026-12-01T20:00:00.000Z");
    await events.click(screen.getByTestId("permission-add"));
    await events.click(screen.getByTestId("permission-add"));

    expect(screen.getByTestId("permission-message")).toHaveTextContent("Это разрешение уже выдано");
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(
      seedConfig.permissions.length + 1,
    );
  });

  it("выдаёт второе временное разрешение с другим интервалом", async () => {
    renderApp();
    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("permission-subject-select"), "Вера Лисицына");
    await events.selectOptions(screen.getByTestId("permission-service-select"), "Учёт");
    fillInterval("2026-12-01T10:00:00.000Z", "2026-12-01T20:00:00.000Z");
    await events.click(screen.getByTestId("permission-add"));
    fillInterval("2026-12-02T10:00:00.000Z", "2026-12-02T20:00:00.000Z");
    await events.click(screen.getByTestId("permission-add"));

    expect(screen.getByTestId("permission-message")).toHaveTextContent("Разрешение выдано");
    expect(screen.getAllByTestId(/^permission-item-/)).toHaveLength(
      seedConfig.permissions.length + 2,
    );
  });
});

describe("несколько источников доступа", () => {
  const permanentAndTemporary: Config = {
    ...seedConfig,
    permissions: [
      ...seedConfig.permissions,
      {
        id: "p6",
        subject: { type: "user", id: "boris" },
        serviceId: "repository",
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
      },
    ],
  };

  it("внутри интервала показывает два источника", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(permanentAndTemporary));
    renderApp();
    await pick("Борис Каримов", "Репозиторий");
    fireEvent.change(screen.getByTestId("evaluation-time"), {
      target: { value: localTimeOf("2026-12-01T10:00:00.000Z") },
    });

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(within(screen.getByTestId("access-sources")).getAllByRole("listitem")).toHaveLength(2);
  });

  it("после окончания оставляет один постоянный источник", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(permanentAndTemporary));
    renderApp();
    await pick("Борис Каримов", "Репозиторий");
    fireEvent.change(screen.getByTestId("evaluation-time"), {
      target: { value: localTimeOf("2026-12-01T15:00:00.000Z") },
    });

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(within(screen.getByTestId("access-sources")).getAllByRole("listitem")).toHaveLength(1);
  });

  it("без активных источников показывает «Доступа нет» и скрывает список", async () => {
    renderWithTimedPermission();
    await pick("Борис Каримов", "Репозиторий");
    fireEvent.change(screen.getByTestId("evaluation-time"), {
      target: { value: localTimeOf("2026-12-01T15:00:00.000Z") },
    });

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });
});

describe("временное разрешение группы", () => {
  const groupTemporary: Config = {
    ...seedConfig,
    permissions: [
      ...seedConfig.permissions,
      {
        id: "p6",
        subject: { type: "group", id: "development" },
        serviceId: "mail",
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
      },
    ],
  };

  it("даёт доступ участнику и называет группу", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(groupTemporary));
    renderApp();
    await pick("Вера Лисицына", "Почта");
    fireEvent.change(screen.getByTestId("evaluation-time"), {
      target: { value: localTimeOf("2026-12-01T10:00:00.000Z") },
    });

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Группа «Разработка»");
  });

  it("после окончания не даёт доступ и не показывает групповой источник", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(groupTemporary));
    renderApp();
    await pick("Вера Лисицына", "Почта");
    fireEvent.change(screen.getByTestId("evaluation-time"), {
      target: { value: localTimeOf("2026-12-01T20:00:00.000Z") },
    });

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });
});

describe("отзыв временного разрешения на экране", () => {
  const revokedDirect: Config = {
    ...seedConfig,
    permissions: [
      {
        ...seedConfig.permissions[2],
        validFrom: "2026-12-01T06:00:00.000Z",
        validUntil: "2026-12-01T15:00:00.000Z",
        revokedAt: "2026-12-01T07:00:00.000Z",
      },
      seedConfig.permissions[1],
    ],
  };

  const setEvaluationTime = (iso: string) => {
    fireEvent.change(screen.getByTestId("evaluation-time"), {
      target: { value: localTimeOf(iso) },
    });
  };

  it("до момента отзыва внутри интервала показывает «Доступ есть» с источником", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokedDirect));
    renderApp();
    await pick("Борис Каримов", "Репозиторий");
    setEvaluationTime("2026-12-01T06:30:00.000Z");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Прямое разрешение");
  });

  it("с момента отзыва (включительно) показывает «Доступа нет» и скрывает источники", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokedDirect));
    renderApp();
    await pick("Борис Каримов", "Репозиторий");
    setEvaluationTime("2026-12-01T07:00:00.000Z");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });

  it("отзыв прямого временного не убирает групповой источник того же сервиса", async () => {
    localStorage.setItem(STORAGE_KEY, exportConfig(revokedDirect));
    renderApp();
    await pick("Анна Белова", "Учёт");
    setEvaluationTime("2026-12-01T10:00:00.000Z");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Группа «Бухгалтерия»");
    expect(screen.getByTestId("access-sources")).not.toHaveTextContent("Прямое разрешение");
  });

  it("два прямых временных на один сервис: после отзыва первого остаётся второй источник", async () => {
    const twoDirect: Config = {
      ...seedConfig,
      permissions: [
        {
          id: "pr1",
          subject: { type: "user", id: "boris" },
          serviceId: "repository",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          revokedAt: "2026-12-01T07:00:00.000Z",
        },
        {
          id: "pr2",
          subject: { type: "user", id: "boris" },
          serviceId: "repository",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
        },
      ],
    };
    localStorage.setItem(STORAGE_KEY, exportConfig(twoDirect));
    renderApp();
    await pick("Борис Каримов", "Репозиторий");
    setEvaluationTime("2026-12-01T10:00:00.000Z");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    const items = within(screen.getByTestId("access-sources")).getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent("Прямое разрешение");
  });

  it("временное групповое с отзывом: до — группа, после — «Доступа нет»", async () => {
    const groupRevoked: Config = {
      ...seedConfig,
      permissions: [
        {
          id: "pr3",
          subject: { type: "group", id: "support" },
          serviceId: "mail",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          revokedAt: "2026-12-01T07:00:00.000Z",
        },
      ],
    };
    localStorage.setItem(STORAGE_KEY, exportConfig(groupRevoked));
    renderApp();
    await pick("Борис Каримов", "Почта");
    setEvaluationTime("2026-12-01T06:30:00.000Z");
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Группа «Поддержка»");

    setEvaluationTime("2026-12-01T07:00:00.000Z");
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });
});

describe("атрибуты data-testid", () => {
  it("сохраняет прежние идентификаторы и добавляет идентификаторы новых элементов", () => {
    renderApp();

    for (const testId of [
      "group-filter",
      "user-select",
      "service-select",
      "access-result",
      "evaluation-time",
      "permission-subject-select",
      "permission-service-select",
      "permission-starts-at",
      "permission-expires-at",
      "permission-add",
    ]) {
      expect(screen.getByTestId(testId)).toBeInTheDocument();
    }
  });

  it("показывает условные элементы только тогда, когда они есть", async () => {
    renderApp();

    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
    expect(screen.queryByTestId("permission-message")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-status")).not.toBeInTheDocument();

    await pick("Анна Белова", "Учёт");
    expect(screen.getByTestId("access-sources")).toBeInTheDocument();

    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("permission-subject-select"), "Анна Белова");
    await events.selectOptions(screen.getByTestId("permission-service-select"), "Учёт");
    await events.click(screen.getByTestId("permission-add"));
    expect(screen.getByTestId("permission-message")).toBeInTheDocument();

    await uploadAndConfirm(exportConfig(seedConfig));
    expect(await screen.findByTestId("import-status")).toBeInTheDocument();
  });

  it("показывает новые data-testid отзыва у временного разрешения", () => {
    const revokedConfig = {
      ...seedConfig,
      permissions: [
        {
          ...seedConfig.permissions[2],
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
        },
      ],
    };
    localStorage.setItem(STORAGE_KEY, exportConfig(revokedConfig));
    renderApp();

    expect(screen.getByTestId("permission-revoke-p3")).toBeInTheDocument();
    expect(screen.getByTestId("permission-revoked-at")).toBeInTheDocument();
    expect(screen.queryByTestId("permission-revoked-term-p3")).not.toBeInTheDocument();
    expect(screen.queryByTestId("permission-revoke-p1")).not.toBeInTheDocument();
  });
});

describe("объяснение доступа на экране", () => {
  it("показывает контейнер только для выбранной пары при допустимом моменте", async () => {
    renderApp(MOSCOW);

    expect(screen.queryByTestId("access-explanation")).not.toBeInTheDocument();

    const events = userEvent.setup();
    await events.selectOptions(screen.getByTestId("user-select"), "Анна Белова");
    expect(screen.queryByTestId("access-explanation")).not.toBeInTheDocument();

    await events.selectOptions(screen.getByTestId("service-select"), "Учёт");
    expect(screen.getByTestId("access-explanation")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("evaluation-time"), { target: { value: "" } });
    expect(screen.queryByTestId("access-explanation")).not.toBeInTheDocument();
    expect(screen.getByTestId("access-result")).toHaveTextContent("Укажите момент расчёта");
  });
});

describe("строки объяснения", () => {
  it("называет прямое и групповое разрешения и их состояние", async () => {
    renderApp(MOSCOW);
    await pick("Анна Белова", "Учёт");

    expect(screen.getByTestId("explanation-item-p1")).toHaveTextContent("Прямое разрешение");
    expect(screen.getByTestId("explanation-item-p1")).toHaveTextContent("действует");
    expect(screen.getByTestId("explanation-item-p2")).toHaveTextContent("Группа «Бухгалтерия»");
    expect(screen.getByTestId("explanation-item-p2")).toHaveTextContent("действует");
  });

  it("не показывает разрешение чужой группы", async () => {
    renderApp(MOSCOW);
    await pick("Борис Каримов", "Репозиторий");

    expect(screen.getByTestId("explanation-item-p3")).toBeInTheDocument();
    expect(screen.queryByTestId("explanation-item-p4")).not.toBeInTheDocument();
  });

  it("показывает четыре состояния и их русские тексты", async () => {
    const config: Config = {
      ...seedConfig,
      permissions: [
        {
          id: "revoked",
          subject: { type: "user", id: "boris" },
          serviceId: "repository",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          revokedAt: "2026-12-01T10:00:00.000Z",
        },
        {
          id: "alive",
          subject: { type: "user", id: "boris" },
          serviceId: "repository",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
        },
      ],
    };
    renderMoscowWith(config);
    await pick("Борис Каримов", "Репозиторий");

    setMoment("2026-12-01T05:00:00.000Z");
    expect(screen.getByTestId("explanation-item-revoked")).toHaveAttribute(
      "data-status",
      "pending",
    );
    expect(screen.getByTestId("explanation-item-revoked")).toHaveTextContent("ещё не началось");

    setMoment("2026-12-01T09:00:00.000Z");
    expect(screen.getByTestId("explanation-item-revoked")).toHaveAttribute("data-status", "active");
    expect(screen.getByTestId("explanation-item-revoked")).toHaveTextContent("действует");

    setMoment("2026-12-01T12:00:00.000Z");
    expect(screen.getByTestId("explanation-item-revoked")).toHaveAttribute(
      "data-status",
      "revoked",
    );
    expect(screen.getByTestId("explanation-item-revoked")).toHaveTextContent("отозвано");

    setMoment("2026-12-01T16:00:00.000Z");
    expect(screen.getByTestId("explanation-item-alive")).toHaveAttribute("data-status", "expired");
    expect(screen.getByTestId("explanation-item-alive")).toHaveTextContent("истекло");
  });

  it("меняет статус при смене момента без перезагрузки", async () => {
    const config: Config = {
      ...seedConfig,
      permissions: [
        {
          id: "pr1",
          subject: { type: "user", id: "boris" },
          serviceId: "repository",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          revokedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
    };
    renderMoscowWith(config);
    await pick("Борис Каримов", "Репозиторий");

    setMoment("2026-12-01T09:00:00.000Z");
    expect(screen.getByTestId("explanation-item-pr1")).toHaveAttribute("data-status", "active");

    setMoment("2026-12-01T12:00:00.000Z");
    expect(screen.getByTestId("explanation-item-pr1")).toHaveAttribute("data-status", "revoked");
  });

  it("оставляет отозванное прямое, пока доступ держит группа", async () => {
    const config: Config = {
      ...seedConfig,
      permissions: [
        {
          id: "p6",
          subject: { type: "user", id: "anna" },
          serviceId: "ledger",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          revokedAt: "2026-12-01T10:00:00.000Z",
        },
        seedConfig.permissions[1],
      ],
    };
    renderMoscowWith(config);
    await pick("Анна Белова", "Учёт");
    setMoment("2026-12-01T12:00:00.000Z");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(within(screen.getByTestId("access-sources")).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Группа «Бухгалтерия»");
    expect(screen.getByTestId("access-sources")).not.toHaveTextContent("Прямое разрешение");
    expect(screen.getByTestId("explanation-item-p6")).toHaveAttribute("data-status", "revoked");
    expect(screen.getByTestId("explanation-item-p2")).toHaveAttribute("data-status", "active");
  });

  it("оставляет отозванное групповое, когда других источников нет", async () => {
    const config: Config = {
      ...seedConfig,
      permissions: [
        {
          id: "pr3",
          subject: { type: "group", id: "support" },
          serviceId: "mail",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
          revokedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
    };
    renderMoscowWith(config);
    await pick("Борис Каримов", "Почта");
    setMoment("2026-12-01T12:00:00.000Z");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
    expect(screen.getByTestId("explanation-item-pr3")).toHaveAttribute("data-status", "revoked");
    expect(screen.getByTestId("explanation-item-pr3")).toHaveTextContent("отозвано");
  });

  it("говорит об отсутствии разрешений у пары", async () => {
    renderApp(MOSCOW);
    await pick("Вера Лисицына", "Учёт");

    expect(screen.getByTestId("access-explanation")).toHaveTextContent(
      "Разрешений для этой пары нет",
    );
    expect(screen.queryAllByTestId(/^explanation-item-/)).toHaveLength(0);
  });

  it("держит число active-строк равным числу источников", async () => {
    renderApp(MOSCOW);
    await pick("Анна Белова", "Учёт");

    const activeRows = screen
      .getAllByTestId(/^explanation-item-/)
      .filter((row) => row.getAttribute("data-status") === "active");
    expect(activeRows).toHaveLength(2);
    expect(within(screen.getByTestId("access-sources")).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
  });

  it("без active-строк не показывает доступ и источники", async () => {
    const config: Config = {
      ...seedConfig,
      permissions: [
        {
          id: "expired",
          subject: { type: "user", id: "boris" },
          serviceId: "repository",
          validFrom: "2026-12-01T06:00:00.000Z",
          validUntil: "2026-12-01T15:00:00.000Z",
        },
      ],
    };
    renderMoscowWith(config);
    await pick("Борис Каримов", "Репозиторий");
    setMoment("2026-12-01T16:00:00.000Z");

    expect(screen.getByTestId("explanation-item-expired")).toBeInTheDocument();
    expect(
      screen
        .getAllByTestId(/^explanation-item-/)
        .filter((row) => row.getAttribute("data-status") === "active"),
    ).toHaveLength(0);
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });

  it("показывает active-строки после импорта файла версии 1", async () => {
    const versionOne = {
      version: 1,
      users: seedConfig.users,
      groups: seedConfig.groups,
      services: seedConfig.services,
      permissions: seedConfig.permissions,
    };
    renderApp(MOSCOW);
    await uploadAndConfirm(JSON.stringify(versionOne));
    await screen.findByTestId("import-status");
    await pick("Анна Белова", "Учёт");

    for (const moment of ["1990-01-01T00:00:00Z", "2100-12-31T23:59:00Z"]) {
      setMoment(moment);
      const rows = screen.getAllByTestId(/^explanation-item-/);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row).toHaveAttribute("data-status", "active");
      }
    }
  });

  it("сохраняет прежние идентификаторы и добавляет идентификаторы объяснения", async () => {
    renderApp(MOSCOW);
    await pick("Анна Белова", "Учёт");

    for (const testId of [
      "group-filter",
      "user-select",
      "service-select",
      "evaluation-time",
      "access-result",
      "access-sources",
      "permission-item-p1",
      "permission-remove-p1",
      "access-explanation",
      "explanation-item-p1",
      "explanation-item-p2",
    ]) {
      expect(screen.getByTestId(testId)).toBeInTheDocument();
    }
  });
});

describe("импорт и сохранённые отзывы", () => {
  const annaRepository = (id: string, revokedAt?: string) => ({
    id,
    subject: { type: "user" as const, id: "anna" },
    serviceId: "repository",
    validFrom: "2026-12-02T06:00:00.000Z",
    validUntil: "2026-12-02T15:00:00.000Z",
    revokedAt,
  });

  const groupMail = (id: string, revokedAt?: string) => ({
    id,
    subject: { type: "group" as const, id: "support" },
    serviceId: "mail",
    validFrom: "2026-12-02T06:00:00.000Z",
    validUntil: "2026-12-02T15:00:00.000Z",
    revokedAt,
  });

  const withPermission = (permission: Permission) => ({
    ...seedConfig,
    permissions: [permission],
  });

  it("после импорта без поправок показывает статус и не показывает блок поправок", async () => {
    renderApp(MOSCOW);
    await uploadAndConfirm(
      exportConfig({ ...seedConfig, permissions: [seedConfig.permissions[4]] }),
    );

    expect(await screen.findByTestId("import-status")).toHaveTextContent("Конфигурация заменена");
    expect(screen.queryByTestId("import-corrections")).not.toBeInTheDocument();
  });

  it("показывает заголовок и точный текст сохранённого отзыва", async () => {
    renderMoscowWith(withPermission(annaRepository("p7", "2026-12-02T09:00:00.000Z")));
    await uploadAndConfirm(exportConfig(withPermission(annaRepository("p9"))));
    await screen.findByTestId("import-status");

    expect(screen.getByTestId("import-corrections")).toHaveTextContent(
      "Отзывы сохранены при импорте",
    );
    expect(screen.getByTestId("import-correction-p9")).toHaveTextContent(
      "Анна Белова: «Репозиторий», отзыв 02.12.2026, 12:00 UTC+03:00 (Europe/Moscow)",
    );
  });

  it("называет группу в поправке", async () => {
    renderMoscowWith(withPermission(groupMail("g1", "2026-12-02T09:00:00.000Z")));
    await uploadAndConfirm(exportConfig(withPermission(groupMail("g9"))));
    await screen.findByTestId("import-status");

    expect(screen.getByTestId("import-correction-g9")).toHaveTextContent(
      "Группа «Поддержка»: «Почта», отзыв 02.12.2026, 12:00 UTC+03:00 (Europe/Moscow)",
    );
  });

  it("не показывает блок, если в файле более ранний отзыв", async () => {
    renderMoscowWith(withPermission(annaRepository("p7", "2026-12-02T10:00:00.000Z")));
    await uploadAndConfirm(
      exportConfig(withPermission(annaRepository("p9", "2026-12-02T09:00:00.000Z"))),
    );
    await screen.findByTestId("import-status");

    expect(screen.queryByTestId("import-corrections")).not.toBeInTheDocument();
  });
});

describe("импорт с поправками и ошибками", () => {
  const annaRepository = (id: string, revokedAt?: string) => ({
    id,
    subject: { type: "user" as const, id: "anna" },
    serviceId: "repository",
    validFrom: "2026-12-02T06:00:00.000Z",
    validUntil: "2026-12-02T15:00:00.000Z",
    revokedAt,
  });

  const withPermission = (permission: Permission) => ({
    ...seedConfig,
    permissions: [permission],
  });

  const renderRevokedAnna = () =>
    renderMoscowWith(withPermission(annaRepository("p7", "2026-12-02T09:00:00.000Z")));

  it("после ошибки скрывает статус и поправки, не меняя конфигурацию и хранилище", async () => {
    renderRevokedAnna();
    await uploadAndConfirm(exportConfig(withPermission(annaRepository("p9"))));
    await screen.findByTestId("import-corrections");
    const afterImport = localStorage.getItem(STORAGE_KEY);

    await uploadRawOops();

    expect(await screen.findByTestId("import-error")).toHaveTextContent(
      "Файл не принят, конфигурация осталась прежней",
    );
    expect(screen.queryByTestId("import-status")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-corrections")).not.toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(afterImport);
    expect(screen.getByTestId("permission-item-p9")).toBeInTheDocument();
  });

  it("повторный успешный импорт убирает ошибку и старый блок поправок", async () => {
    renderRevokedAnna();
    await uploadAndConfirm(exportConfig(withPermission(annaRepository("p9"))));
    await screen.findByTestId("import-corrections");
    await uploadRawOops();
    await screen.findByTestId("import-error");

    await uploadAndConfirm(
      exportConfig(withPermission(annaRepository("p9", "2026-12-02T09:00:00.000Z"))),
    );

    expect(await screen.findByTestId("import-status")).toBeInTheDocument();
    expect(screen.queryByTestId("import-error")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-corrections")).not.toBeInTheDocument();
  });

  it("при отсутствии других источников закрывает доступ и показывает отозванное разрешение", async () => {
    renderRevokedAnna();
    await uploadAndConfirm(exportConfig(withPermission(annaRepository("p9"))));
    await screen.findByTestId("import-corrections");
    await pick("Анна Белова", "Репозиторий");
    setMoment("2026-12-02T10:00:00.000Z");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
    expect(screen.getByTestId("explanation-item-p9")).toHaveAttribute("data-status", "revoked");
    expect(
      screen
        .getAllByTestId(/^explanation-item-/)
        .filter((row) => row.getAttribute("data-status") === "active"),
    ).toHaveLength(0);
  });

  it("при другом активном источнике сохраняет доступ и называет группу", async () => {
    renderRevokedAnna();
    const file = {
      ...seedConfig,
      permissions: [
        annaRepository("p9"),
        {
          id: "p10",
          subject: { type: "group" as const, id: "accounting" },
          serviceId: "repository",
        },
      ],
    };
    await uploadAndConfirm(exportConfig(file));
    await screen.findByTestId("import-corrections");
    await pick("Анна Белова", "Репозиторий");
    setMoment("2026-12-02T10:00:00.000Z");

    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступ есть");
    expect(screen.getByTestId("access-sources")).toHaveTextContent("Группа «Бухгалтерия»");
    expect(screen.getByTestId("explanation-item-p9")).toHaveAttribute("data-status", "revoked");
  });
});

describe("идентификаторы и файл версии 2", () => {
  it("сохраняет прежние data-testid импорта и не показывает новые без поправок", async () => {
    renderApp(MOSCOW);

    expect(screen.getByTestId("import-input")).toBeInTheDocument();
    expect(screen.getByTestId("export-link")).toBeInTheDocument();
    expect(screen.getByTestId("access-result")).toBeInTheDocument();

    await uploadAndConfirm(exportConfig(seedConfig));
    expect(await screen.findByTestId("import-status")).toBeInTheDocument();
    expect(screen.queryByTestId("import-corrections")).not.toBeInTheDocument();
  });

  it("сохраняет отзыв при импорте файла версии 2", async () => {
    const permission = {
      id: "p6",
      subject: { type: "user" as const, id: "anna" },
      serviceId: "ledger",
      validFrom: "2026-12-02T06:00:00.000Z",
      validUntil: "2026-12-02T15:00:00.000Z",
    };
    renderMoscowWith({
      ...seedConfig,
      permissions: [{ ...permission, revokedAt: "2026-12-02T09:00:00.000Z" }],
    });
    const versionTwoFile = {
      version: 2,
      users: seedConfig.users,
      groups: seedConfig.groups,
      services: seedConfig.services,
      permissions: [permission],
    };

    await uploadAndConfirm(JSON.stringify(versionTwoFile));

    expect(await screen.findByTestId("import-status")).toHaveTextContent("Конфигурация заменена");
    expect(screen.getByTestId("import-corrections")).toHaveTextContent(
      "Анна Белова: «Учёт», отзыв 02.12.2026, 12:00 UTC+03:00 (Europe/Moscow)",
    );
    expect(screen.queryByTestId("permission-revoke-p6")).not.toBeInTheDocument();
    await pick("Анна Белова", "Учёт");
    setMoment("2026-12-02T10:00:00.000Z");
    expect(screen.getByTestId("access-result")).toHaveTextContent("Доступа нет");
    expect(screen.queryByTestId("access-sources")).not.toBeInTheDocument();
  });
});

describe("предпросмотр импорта на экране", () => {
  const onlySupportMail = {
    ...seedConfig,
    permissions: [seedConfig.permissions[4]],
  };

  const exportHref = () => screen.getByTestId("export-link").getAttribute("href") ?? "";

  it("AC03: контрольный пример p5/p6/p3 показывает ровно три строки и применяет файл", async () => {
    renderApp(MOSCOW);
    const events = userEvent.setup();

    await events.selectOptions(screen.getByTestId("permission-subject-select"), "Анна Белова");
    await events.selectOptions(screen.getByTestId("permission-service-select"), "Почта");
    await events.click(screen.getByTestId("permission-add"));
    await events.click(screen.getByTestId("permission-remove-p5"));

    const file = {
      ...seedConfig,
      permissions: seedConfig.permissions.map((permission) =>
        permission.id === "p3" ? { ...permission, serviceId: "mail" } : permission,
      ),
    };
    await upload(exportConfig(file));

    await screen.findByTestId("import-preview");
    expect(screen.getAllByTestId(/^import-preview-(added|removed|changed|kept)-/)).toHaveLength(3);
    expect(screen.getByTestId("import-preview-added-p5")).toBeInTheDocument();
    expect(screen.getByTestId("import-preview-removed-p6")).toBeInTheDocument();
    expect(screen.getByTestId("import-preview-changed-p3")).toBeInTheDocument();

    await events.click(screen.getByTestId("import-confirm"));

    expect(decodeURIComponent(exportHref())).toBe(
      `data:application/json;charset=utf-8,${exportConfig(file)}`,
    );
  });

  it("AC06: предпросмотр не меняет расчёт, экспорт и localStorage", async () => {
    renderApp(MOSCOW);
    await pick("Анна Белова", "Учёт");
    setMoment("2026-12-01T10:00:00.000Z");
    const accessBefore = screen.getByTestId("access-result").textContent;
    const sourcesBefore = screen.getByTestId("access-sources").textContent;
    const hrefBefore = exportHref();
    const storageBefore = localStorage.getItem(STORAGE_KEY);

    await upload(exportConfig(onlySupportMail));
    await screen.findByTestId("import-preview");

    expect(screen.getByTestId("access-result").textContent).toBe(accessBefore);
    expect(screen.getByTestId("access-sources").textContent).toBe(sourcesBefore);
    expect(exportHref()).toBe(hrefBefore);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(storageBefore);
    expect(screen.queryByTestId("import-status")).not.toBeInTheDocument();
  });

  it("AC09: отмена скрывает предпросмотр и не меняет данные", async () => {
    renderApp(MOSCOW);
    await pick("Анна Белова", "Учёт");
    setMoment("2026-12-01T10:00:00.000Z");
    const accessBefore = screen.getByTestId("access-result").textContent;
    const hrefBefore = exportHref();

    await upload(exportConfig(onlySupportMail));
    await screen.findByTestId("import-preview");
    await userEvent.setup().click(screen.getByTestId("import-cancel"));

    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-status")).not.toBeInTheDocument();
    expect(screen.getByTestId("access-result").textContent).toBe(accessBefore);
    expect(exportHref()).toBe(hrefBefore);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("AC07: перезагрузка не применяет ожидающий файл и сохраняет прежнее состояние", async () => {
    const first = renderApp(MOSCOW);
    await pick("Анна Белова", "Учёт");
    setMoment("2026-12-01T10:00:00.000Z");
    const accessBefore = screen.getByTestId("access-result").textContent;
    const hrefBefore = exportHref();

    await upload(exportConfig(onlySupportMail));
    await screen.findByTestId("import-preview");
    first.unmount();

    renderApp(MOSCOW);

    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();
    expect(exportHref()).toBe(hrefBefore);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    await pick("Анна Белова", "Учёт");
    setMoment("2026-12-01T10:00:00.000Z");
    expect(screen.getByTestId("access-result").textContent).toBe(accessBefore);
  });

  it("пересчитывает строки и показывает уведомление после удаления при открытом предпросмотре", async () => {
    renderApp(MOSCOW);
    const file = {
      ...seedConfig,
      permissions: seedConfig.permissions.map((permission) =>
        permission.id === "p3" ? { ...permission, serviceId: "mail" } : permission,
      ),
    };
    await upload(exportConfig(file));
    await screen.findByTestId("import-preview-changed-p3");

    await userEvent.setup().click(screen.getByTestId("permission-remove-p3"));

    expect(screen.getByTestId("import-preview-added-p3")).toBeInTheDocument();
    expect(screen.queryByTestId("import-preview-changed-p3")).not.toBeInTheDocument();
    expect(screen.getByTestId("import-preview-current-changed")).toBeInTheDocument();

    await userEvent.setup().click(screen.getByTestId("import-confirm"));

    expect(decodeURIComponent(exportHref())).toBe(
      `data:application/json;charset=utf-8,${exportConfig(file)}`,
    );
  });
});
