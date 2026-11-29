const zonedParts = (instant: Date, timeZone: string): Record<string, string> => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const values: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = part.value;
    }
  }
  return values;
};

/** Локальное настенное время `YYYY-MM-DDTHH:mm` для значения поля datetime-local. */
export const formatLocalDateTime = (instant: Date, timeZone: string): string => {
  const { year, month, day, hour, minute } = zonedParts(instant, timeZone);
  return `${year}-${month}-${day}T${hour}:${minute}`;
};

export type ParseReason = "empty" | "format" | "nonexistent" | "ambiguous";
export type LocalDateTimeResult = { ok: true; instant: Date } | { ok: false; reason: ParseReason };

const WALL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

const utcMilliseconds = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number => {
  const value = new Date(0);
  value.setUTCFullYear(year, month - 1, day);
  value.setUTCHours(hour, minute, second, 0);
  return value.getTime();
};

/** Настенное время `YYYY-MM-DDTHH:mm` как миллисекунды UTC либо `null`, если такого нет. */
const wallMilliseconds = (value: string): number | null => {
  const match = WALL_PATTERN.exec(value);
  if (!match) {
    return null;
  }
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || hour > 23 || minute > 59) {
    return null;
  }
  const wall = utcMilliseconds(year, month, day, hour, minute, 0);
  const check = new Date(wall);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return wall;
};

const offsetMinutes = (instant: number, timeZone: string): number => {
  const { year, month, day, hour, minute, second } = zonedParts(new Date(instant), timeZone);
  const asUtc = utcMilliseconds(
    Number(year),
    Number(month),
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  return Math.round((asUtc - instant) / 60_000);
};

const wallAt = (instant: number, timeZone: string): number => {
  const { year, month, day, hour, minute, second } = zonedParts(new Date(instant), timeZone);
  return utcMilliseconds(
    Number(year),
    Number(month),
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
};

/**
 * Переводит локальное настенное время в момент. Возвращает `nonexistent` для пропущенного
 * при переводе часов часа и `ambiguous` для повторяющегося, не угадывая момент.
 */
export const parseLocalDateTime = (value: string, timeZone: string): LocalDateTimeResult => {
  if (value === "") {
    return { ok: false, reason: "empty" };
  }
  const wall = wallMilliseconds(value);
  if (wall === null) {
    return { ok: false, reason: "format" };
  }

  const offsets = new Set<number>();
  for (const shift of [-26, 0, 26]) {
    offsets.add(offsetMinutes(wall + shift * 3_600_000, timeZone));
  }
  const candidates = [...new Set([...offsets].map((offset) => wall - offset * 60_000))]
    .filter((instant) => wallAt(instant, timeZone) === wall)
    .sort((left, right) => left - right);

  if (candidates.length === 0) {
    return { ok: false, reason: "nonexistent" };
  }
  if (candidates.length > 1) {
    return { ok: false, reason: "ambiguous" };
  }
  return { ok: true, instant: new Date(candidates[0]) };
};

export type ZonedInstantParts = { date: string; time: string; offset: string };

/** Части момента для показа срока: дата и время в зоне, смещение UTC этой зоны. */
export const formatUtcInstant = (instant: Date, timeZone: string): ZonedInstantParts => {
  const { year, month, day, hour, minute } = zonedParts(instant, timeZone);
  const offset = offsetMinutes(instant.getTime(), timeZone);
  const sign = offset < 0 ? "-" : "+";
  const absolute = Math.abs(offset);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  return {
    date: `${day}.${month}.${year}`,
    time: `${hour}:${minute}`,
    offset: `UTC${sign}${hours}:${minutes}`,
  };
};
