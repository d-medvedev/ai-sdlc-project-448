import { describe, expect, it } from "vitest";
import type { Permission } from "../domain/model";
import { formatPermissionTerm } from "./term";

const temporary = (validFrom: string, validUntil: string): Permission => ({
  id: "p6",
  subject: { type: "user", id: "boris" },
  serviceId: "repository",
  validFrom,
  validUntil,
});

describe("отображение срока разрешения", () => {
  it("показывает обе даты, время, смещение UTC и пояс отображения", () => {
    const permission = temporary("2026-12-01T06:00:00.000Z", "2026-12-01T15:00:00.000Z");

    expect(formatPermissionTerm(permission, "Europe/Moscow")).toBe(
      "01.12.2026, 09:00 UTC+03:00 — 01.12.2026, 18:00 UTC+03:00 (Europe/Moscow)",
    );
  });

  it("считает смещение UTC для каждой границы отдельно", () => {
    const permission = temporary("2026-03-28T12:00:00.000Z", "2026-03-30T12:00:00.000Z");

    expect(formatPermissionTerm(permission, "Europe/Berlin")).toBe(
      "28.03.2026, 13:00 UTC+01:00 — 30.03.2026, 14:00 UTC+02:00 (Europe/Berlin)",
    );
  });

  it("не показывает срок для постоянного разрешения", () => {
    const permission: Permission = {
      id: "p1",
      subject: { type: "user", id: "anna" },
      serviceId: "ledger",
    };

    expect(formatPermissionTerm(permission, "Europe/Moscow")).toBeNull();
  });
});
