import { MantineProvider } from "@mantine/core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { App } from "./App";

const renderApp = () =>
  render(
    <MantineProvider>
      <App />
    </MantineProvider>,
  );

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
