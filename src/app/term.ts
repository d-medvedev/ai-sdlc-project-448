import type { Permission } from "../domain/model";
import { formatUtcInstant } from "./time";

/**
 * Срок действия для панели разрешений. Для постоянного или некорректного интервала — `null`.
 * Смещение UTC считается для каждой границы отдельно, поэтому переход на летнее время виден.
 */
export const formatPermissionTerm = (permission: Permission, timeZone: string): string | null => {
  const { validFrom, validUntil } = permission;
  if (validFrom === undefined || validUntil === undefined) {
    return null;
  }
  const from = Date.parse(validFrom);
  const until = Date.parse(validUntil);
  if (!Number.isFinite(from) || !Number.isFinite(until) || from >= until) {
    return null;
  }
  const start = formatUtcInstant(new Date(from), timeZone);
  const end = formatUtcInstant(new Date(until), timeZone);
  return `${start.date}, ${start.time} ${start.offset} — ${end.date}, ${end.time} ${end.offset} (${timeZone})`;
};

/** Момент досрочного отзыва для панели разрешений; только у временного с истёкшим либо
 *  заданным моментом отзыва. У постоянного, неотозванного или с неразбираемым моментом — `null`. */
export const formatRevokedTerm = (permission: Permission, timeZone: string): string | null => {
  const { validFrom, validUntil, revokedAt } = permission;
  if (validFrom === undefined || validUntil === undefined || revokedAt === undefined) {
    return null;
  }
  const milliseconds = Date.parse(revokedAt);
  if (!Number.isFinite(milliseconds)) {
    return null;
  }
  const { date, time, offset } = formatUtcInstant(new Date(milliseconds), timeZone);
  return `${date}, ${time} ${offset} (${timeZone})`;
};
