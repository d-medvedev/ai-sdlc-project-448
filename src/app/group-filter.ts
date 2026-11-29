import type { User } from "../domain/model";

/** Отбирает сотрудников выбранной группы; при `""` возвращает всех. */
export const filterUsersByGroup = (users: User[], groupId: string): User[] =>
  users.filter((user) => groupId === "" || user.groupIds.includes(groupId));

/** Оставляет выбранного сотрудника, только если он есть среди отобранных. */
export const resolveSelectedUser = (
  users: User[],
  groupId: string,
  selectedUserId: string,
): string =>
  filterUsersByGroup(users, groupId).some((user) => user.id === selectedUserId)
    ? selectedUserId
    : "";
