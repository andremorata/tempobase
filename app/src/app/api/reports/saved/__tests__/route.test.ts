import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { id: "user-1", role: "Member" },
  projectAccess: [] as Array<{ projectId: string }>,
  taskAccess: [] as Array<{ taskId: string }>,
  reports: [
    { id: "own", accountId: "acct-1", createdByUserId: "user-1" },
    { id: "other", accountId: "acct-1", createdByUserId: "user-2" },
    { id: "elsewhere", accountId: "acct-2", createdByUserId: "user-3" },
  ].map((report) => ({ ...report, name: report.id, reportType: "Summary", filtersJson: "{}" })),
}));

vi.mock("@/lib/auth/helpers", () => ({
  requireAuth: vi.fn(),
  getCurrentTenantId: vi.fn(async () => "acct-1"),
  getCurrentUser: vi.fn(async () => db.user),
  authErrorResponse: vi.fn(() => null),
}));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    userProjectAccess: { findMany: vi.fn(async () => db.projectAccess) },
    userTaskAccess: { findMany: vi.fn(async () => db.taskAccess) },
    savedReport: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        db.reports.filter((report) => Object.entries(where).every(([key, value]) => report[key as "id"] === value))
      ),
    },
  },
}));

import { GET } from "../route";

const list = async () => ((await (await GET()).json()) as Array<{ id: string }>).map((report) => report.id);

describe("Listing saved reports", () => {
  beforeEach(() => {
    db.projectAccess = [];
    db.taskAccess = [];
  });

  it.each(["Owner", "Admin", "Manager"])("shows every report of the workspace to %s with full access", async (role) => {
    db.user = { id: "user-1", role };

    expect(await list()).toEqual(["own", "other"]);
  });

  it.each([
    ["project", { projectAccess: [{ projectId: "p1" }] }],
    ["task", { taskAccess: [{ taskId: "t1" }] }],
  ])("shows only their own reports to a manager with limited %s access", async (_kind, access) => {
    db.user = { id: "user-1", role: "Manager" };
    Object.assign(db, access);

    expect(await list()).toEqual(["own"]);
  });

  it.each(["Member", "Viewer"])("shows only their own reports to %s", async (role) => {
    db.user = { id: "user-1", role };

    expect(await list()).toEqual(["own"]);
  });
});
