import { describe, expect, it } from "vitest";
import { formatLocalDateTime, parseLocalDateTime } from "./time";

describe("форматирование локального времени", () => {
  it("возвращает момент в формате datetime-local для заданной зоны", () => {
    expect(formatLocalDateTime(new Date("2026-11-29T07:17:42.000Z"), "Europe/Moscow")).toBe(
      "2026-11-29T10:17",
    );
  });
});

describe("разбор локального времени", () => {
  it("возвращает момент для обычного местного времени", () => {
    expect(parseLocalDateTime("2026-12-01T09:00", "Europe/Berlin")).toEqual({
      ok: true,
      instant: new Date("2026-12-01T08:00:00.000Z"),
    });
  });

  it("отклоняет время, которого не существует при переводе часов вперёд", () => {
    expect(parseLocalDateTime("2026-03-29T02:30", "Europe/Berlin")).toEqual({
      ok: false,
      reason: "nonexistent",
    });
  });

  it("отклоняет время, которое встречается дважды при переводе часов назад", () => {
    expect(parseLocalDateTime("2026-10-25T02:30", "Europe/Berlin")).toEqual({
      ok: false,
      reason: "ambiguous",
    });
  });
});
