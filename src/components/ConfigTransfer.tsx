import { Alert, Button, Group, List, Paper, Stack, Text, Title } from "@mantine/core";
import type { ImportPreview, ImportSelection, ImportState, PrepareImportResult } from "../app";

type Props = {
  exportJson: () => string;
  importState: ImportState;
  importPreview: ImportPreview | null;
  onBeginImport: () => ImportSelection;
  onPrepareImport: (selection: ImportSelection, text: string) => PrepareImportResult;
  onConfirmImport: (expectedRevision: string) => void;
  onCancelImport: () => void;
};

export const ConfigTransfer = ({
  exportJson,
  importState,
  importPreview,
  onBeginImport,
  onPrepareImport,
  onConfirmImport,
  onCancelImport,
}: Props) => {
  const handleFile = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    const selection = onBeginImport();
    try {
      onPrepareImport(selection, await file.text());
    } catch {
      onPrepareImport(selection, "");
    }
  };

  const corrections = importState.kind === "confirmed" ? importState.corrections : [];

  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Title order={2} size="h3">
          Конфигурация
        </Title>
        <Group>
          <Button
            component="a"
            variant="default"
            data-testid="export-link"
            download="access-policy-config.json"
            href={`data:application/json;charset=utf-8,${encodeURIComponent(exportJson())}`}
          >
            Экспортировать
          </Button>
          <input
            type="file"
            accept=".json,application/json"
            aria-label="Импортировать конфигурацию"
            data-testid="import-input"
            onChange={(event) => {
              void handleFile(event.currentTarget.files?.[0]);
              event.currentTarget.value = "";
            }}
          />
        </Group>
        {importState.kind === "confirmed" && (
          <Text data-testid="import-status">Конфигурация заменена</Text>
        )}
        {importState.kind === "confirmed" && corrections.length > 0 && (
          <Alert color="blue" title="Отзывы сохранены при импорте" data-testid="import-corrections">
            <List>
              {corrections.map((correction) => (
                <List.Item
                  key={correction.permissionId}
                  data-testid={`import-correction-${correction.permissionId}`}
                >
                  {correction.text}
                </List.Item>
              ))}
            </List>
          </Alert>
        )}
        {importState.kind === "error" && (
          <Alert
            color="red"
            title="Файл не принят, конфигурация осталась прежней"
            data-testid="import-error"
          >
            <List>
              {importState.errors.map((error) => (
                <List.Item key={error}>{error}</List.Item>
              ))}
            </List>
          </Alert>
        )}
        {importState.kind === "preview" && importPreview !== null && (
          <Paper withBorder p="md" data-testid="import-preview">
            <Stack gap="sm">
              <Title order={3} size="h4">
                Предпросмотр импорта
              </Title>
              {importPreview.currentChanged && (
                <Alert color="yellow" data-testid="import-preview-current-changed">
                  Текущая конфигурация изменилась после выбора файла. Строки пересчитаны.
                </Alert>
              )}
              {importPreview.rows.length > 0 && (
                <List>
                  {importPreview.rows.map((row) => (
                    <List.Item
                      key={`${row.kind}-${row.permissionId}`}
                      data-testid={`import-preview-${row.kind}-${row.permissionId}`}
                    >
                      {row.text}
                    </List.Item>
                  ))}
                </List>
              )}
              {importPreview.entitySummaries.map((summary) => (
                <Text key={summary.kind} data-testid={`import-preview-${summary.kind}`}>
                  {summary.text}
                </Text>
              ))}
              {importPreview.isEmpty && (
                <Text data-testid="import-preview-empty">Изменений нет</Text>
              )}
              <Group>
                <Button
                  data-testid="import-confirm"
                  onClick={() => onConfirmImport(importPreview.revision)}
                >
                  Применить
                </Button>
                <Button variant="default" data-testid="import-cancel" onClick={onCancelImport}>
                  Отменить
                </Button>
              </Group>
            </Stack>
          </Paper>
        )}
      </Stack>
    </Paper>
  );
};
