import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { id: "manager", role: "Manager" },
  projectAccess: [] as Array<{ projectId: string }>,
  taskAccess: [] as Array<{ taskId: string }>,
  update: vi.fn(async () => ({ id: "r1", name: "Renamed", reportType: "Summary", filtersJson: "{}" })),
  remove: vi.fn(),
}));

vi.mock("@/lib/auth/helpers", () => ({
  requireAuth: vi.fn(),
  getCurrentTenantId: vi.fn(async () => "acct"),
  getCurrentUser: vi.fn(async () => db.user),
  authErrorResponse: vi.fn(() => null),
}));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    userProjectAccess: { findMany: vi.fn(async () => db.projectAccess) },
    userTaskAccess: { findMany: vi.fn(async () => db.taskAccess) },
    savedReport: {
      findUnique: vi.fn(async () => ({ accountId: "acct", createdByUserId: "creator" })),
      update: db.update,
      delete: db.remove,
    },
  },
}));

import { DELETE, PUT } from "../route";

const params = { params: Promise.resolve({ id: "r1" }) };
const routes: Array<[string, () => Promise<Response>]> = [
  ["updating", () => PUT({ json: async () => ({ name: "Renamed", reportType: "Summary" }) } as NextRequest, params)],
  ["deleting", () => DELETE({} as NextRequest, params)],
];
const writes = () => db.update.mock.calls.length + db.remove.mock.calls.length;

describe.each(routes)("%s a saved report", (_name, call) => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.user = { id: "manager", role: "Manager" };
    db.projectAccess = [];
    db.taskAccess = [];
  });

  it.each([
    ["project", { projectAccess: [{ projectId: "p1" }] }],
    ["task", { taskAccess: [{ taskId: "t1" }] }],
  ])("gets 404 for a manager with limited %s access who did not create it", async (_kind, access) => {
    Object.assign(db, access);

    expect((await call()).status).toBe(404);
    expect(writes()).toBe(0);
  });

  it("succeeds for its creator with limited access", async () => {
    db.user = { id: "creator", role: "Manager" };
    db.projectAccess = [{ projectId: "p1" }];

    expect((await call()).ok).toBe(true);
    expect(writes()).toBe(1);
  });

  it("succeeds for a manager with access to everything", async () => {
    expect((await call()).ok).toBe(true);
    expect(writes()).toBe(1);
  });
});
