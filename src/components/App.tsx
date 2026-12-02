import { Container, List, NativeSelect, Paper, Stack, Text, TextInput, Title } from "@mantine/core";
import { useState } from "react";
import { filterUsersByGroup, resolveSelectedUser, useSimulator } from "../app";
import type { AccessSource, Config, PermissionState } from "../app";
import { ConfigTransfer } from "./ConfigTransfer";
import { PermissionsPanel } from "./PermissionsPanel";

const describeSource = (source: AccessSource, config: Config): string => {
  if (source.kind === "direct") {
    return "Прямое разрешение";
  }
  const group = config.groups.find((candidate) => candidate.id === source.groupId);
  return `Группа «${group?.name ?? source.groupId}»`;
};

const describeState = (status: PermissionState): string => {
  switch (status) {
    case "active":
      return "действует";
    case "pending":
      return "ещё не началось";
    case "expired":
      return "истекло";
    case "revoked":
      return "отозвано";
  }
};

type Props = {
  /** Пояс ввода и показа; в приложении не задаётся, тесты фиксируют его явно. */
  timeZone?: string;
};

export const App = ({ timeZone }: Props = {}) => {
  const {
    config,
    evaluationTime,
    setEvaluationTime,
    checkAccess,
    explainAccess,
    grantPermission,
    revokePermission,
    removePermission,
    exportJson,
    importState,
    importPreview,
    beginImportSelection,
    prepareImport,
    confirmImport,
    cancelImport,
  } = useSimulator(timeZone);
  const [userId, setUserId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [serviceId, setServiceId] = useState("");

  const result = userId && serviceId ? checkAccess(userId, serviceId) : null;
  const explanation = userId && serviceId ? explainAccess(userId, serviceId) : null;
  const explanationItems =
    explanation !== null && !("error" in explanation) ? explanation.items : [];
  const sources = result !== null && !("error" in result) && result.granted ? result.sources : [];
  const answer =
    result === null
      ? "Выберите сотрудника и сервис"
      : "error" in result
        ? result.error
        : result.granted
          ? "Доступ есть"
          : "Доступа нет";

  return (
    <Container size="sm" py="xl">
      <Stack gap="md">
        <Title order={1}>Симулятор политик доступа</Title>
        <NativeSelect
          label="Группа"
          data-testid="group-filter"
          value={groupId}
          onChange={(event) => {
            const nextGroupId = event.currentTarget.value;
            setGroupId(nextGroupId);
            setUserId(resolveSelectedUser(config.users, nextGroupId, userId));
          }}
          data={[
            { value: "", label: "Все группы" },
            ...config.groups.map((group) => ({ value: group.id, label: group.name })),
          ]}
        />
        <NativeSelect
          label="Сотрудник"
          data-testid="user-select"
          value={userId}
          onChange={(event) => setUserId(event.currentTarget.value)}
          data={[
            { value: "", label: "Не выбран" },
            ...filterUsersByGroup(config.users, groupId).map((user) => ({
              value: user.id,
              label: user.name,
            })),
          ]}
        />
        <NativeSelect
          label="Сервис"
          data-testid="service-select"
          value={serviceId}
          onChange={(event) => setServiceId(event.currentTarget.value)}
          data={[
            { value: "", label: "Не выбран" },
            ...config.services.map((service) => ({ value: service.id, label: service.name })),
          ]}
        />
        <TextInput
          label="Момент расчёта"
          type="datetime-local"
          data-testid="evaluation-time"
          value={evaluationTime}
          onChange={(event) => setEvaluationTime(event.currentTarget.value)}
        />
        <Paper withBorder p="md">
          <Text data-testid="access-result" fw={600}>
            {answer}
          </Text>
          {sources.length > 0 && (
            <List data-testid="access-sources" mt="sm">
              {sources.map((source) => (
                <List.Item key={source.permissionId}>{describeSource(source, config)}</List.Item>
              ))}
            </List>
          )}
          {explanation !== null && !("error" in explanation) && (
            <Stack gap={4} mt="sm" data-testid="access-explanation">
              {explanationItems.length === 0 ? (
                <Text size="sm">Разрешений для этой пары нет</Text>
              ) : (
                explanationItems.map((item) => (
                  <Text
                    key={item.permissionId}
                    size="sm"
                    data-testid={`explanation-item-${item.permissionId}`}
                    data-status={item.status}
                  >
                    {describeSource(item, config)} — {describeState(item.status)}
                  </Text>
                ))
              )}
            </Stack>
          )}
        </Paper>
        <PermissionsPanel
          config={config}
          timeZone={timeZone}
          onGrant={grantPermission}
          onRevoke={revokePermission}
          onRemove={removePermission}
        />
        <ConfigTransfer
          exportJson={exportJson}
          importState={importState}
          importPreview={importPreview}
          onBeginImport={beginImportSelection}
          onPrepareImport={prepareImport}
          onConfirmImport={confirmImport}
          onCancelImport={cancelImport}
        />
      </Stack>
    </Container>
  );
};
