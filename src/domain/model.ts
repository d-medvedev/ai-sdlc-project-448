export type User = { id: string; name: string; groupIds: string[] };

export type Group = { id: string; name: string };

export type Service = { id: string; name: string };

export type Subject = { type: "user" | "group"; id: string };

export type Permission = {
  id: string;
  subject: Subject;
  serviceId: string;
  /** Начало интервала в UTC. Вместе с validUntil ограничивает действие разрешения. */
  validFrom?: string;
  /** Окончание интервала в UTC; не включается. Отсутствие обеих границ — постоянное разрешение. */
  validUntil?: string;
};

export type Config = {
  users: User[];
  groups: Group[];
  services: Service[];
  permissions: Permission[];
};
