import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { id: "member-1", role: "Member" },
  report: {} as Record<string, unknown>,
  reports: [] as Array<Record<string, unknown>>,
  creatorActive: true,
  projectAccess: [] as Array<{ projectId: string }>,
  taskAccess: [] as Array<{ taskId: string }>,
}));

vi.mock("@/lib/auth/helpers", () => ({
  requireAuth: vi.fn(() => Promise.resolve()),
  requireTracker: vi.fn(() => Promise.resolve()),
  getCurrentTenantId: vi.fn(() => Promise.resolve("acct-1")),
  getCurrentUser: vi.fn(() => Promise.resolve(db.user)),
  authErrorResponse: vi.fn(() => null),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    user: { findUnique: vi.fn(() => Promise.resolve({ canViewAmounts: true })) },
    userProjectAccess: { findMany: vi.fn(() => Promise.resolve(db.projectAccess)) },
    userTaskAccess: { findMany: vi.fn(() => Promise.resolve(db.taskAccess)) },
    sharedReport: {
      findFirst: vi.fn(({ where }: { where: { name: string } }) =>
        Promise.resolve(where.name === db.report.name && db.creatorActive ? { ...db.report } : null)
      ),
      findMany: vi.fn(({ where }: { where: Record<string, unknown> & { createdBy?: Record<string, unknown> } }) => {
        const { createdBy = {}, ...own } = where;
        const matches = (row: Record<string, unknown>, filter: Record<string, unknown>) =>
          Object.entries(filter).every(([key, value]) => row[key] === value);
        return Promise.resolve(
          db.reports.filter((r) => matches(r, own) && matches(r.createdBy as Record<string, unknown>, createdBy))
        );
      }),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        Object.assign(db.report, data);
        return Promise.resolve({ ...db.report });
      }),
      findUnique: vi.fn(() => Promise.resolve({ ...db.report })),
      delete: vi.fn(() => {
        db.report = {};
        return Promise.resolve();
      }),
      create: vi.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: "share-2", createdAt: new Date(), ...data })
      ),
    },
  },
  __esModule: true,
}));

import { prisma } from "@/lib/db/prisma";
import { GET, POST } from "../route";
import { DELETE } from "../[id]/route";

const original = {
  id: "share-1",
  accountId: "acct-1",
  createdByUserId: "owner-1",
  name: "Client report",
  token: "original-token",
  reportType: "Summary",
  filtersJson: JSON.stringify({ from: "2026-01-01", to: "2026-01-31" }),
  expiresAt: null,
  createdAt: new Date("2026-01-01"),
};

const save = (body: Record<string, unknown> = {}) =>
  POST(
    new NextRequest("http://localhost/api/reports/shares", {
      method: "POST",
      body: JSON.stringify({ name: "Client report", reportType: "Detailed", ...body }),
    })
  );

async function expectRefused(response: Response) {
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: "A shared report with this name belongs to someone else. Choose another name.",
    code: "NAME_TAKEN",
  });
  expect(db.report).toEqual(original);
}

describe("Replacing a shared report", () => {
  beforeEach(() => {
    db.user = { id: "member-1", role: "Member" };
    db.creatorActive = true;
    db.report = { ...original };
    db.projectAccess = [];
    db.taskAccess = [];
  });

  it("keeps a report created by someone else unchanged for a member", async () => {
    await expectRefused(await save({ overwrite: true }));
  });

  it("does not offer a member to overwrite a report created by someone else", async () => {
    await expectRefused(await save());
  });

  it("lets a member save under another name", async () => {
    const response = await save({ name: "My report" });

    expect(response.status).toBe(201);
    expect((await response.json()).token).not.toBe("original-token");
    expect(db.report).toEqual(original);
  });

  it("asks the creator to confirm, then replaces the report and keeps its link", async () => {
    db.user = { id: "owner-1", role: "Member" };

    const conflict = await save();
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).code).toBe("DUPLICATE_NAME");

    const response = await save({ overwrite: true });
    expect(response.status).toBe(200);
    expect((await response.json()).token).toBe("original-token");
    expect(db.report.reportType).toBe("Detailed");
  });

  it.each(["Owner", "Admin", "Manager"])("lets %s replace a report created by someone else", async (role) => {
    db.user = { id: "manager-1", role };

    const response = await save({ overwrite: true });

    expect(response.status).toBe(200);
    expect(db.report).toMatchObject({ reportType: "Detailed", createdByUserId: "owner-1" });
  });

  it.each([
    ["project", { projectAccess: [{ projectId: "p1" }] }],
    ["task", { taskAccess: [{ taskId: "t1" }] }],
  ])("keeps the report unchanged for a manager with limited %s access", async (_kind, access) => {
    db.user = { id: "manager-1", role: "Manager" };
    Object.assign(db, access);

    await expectRefused(await save({ overwrite: true }));
  });
});

describe("Reusing the name of a link whose creator left", () => {
  it("creates a new link and leaves the old one unchanged", async () => {
    db.user = { id: "owner-1", role: "Owner" };
    db.creatorActive = false;
    db.report = { ...original };

    const response = await save();

    expect(response.status).toBe(201);
    expect((await response.json()).token).not.toBe("original-token");
    expect(db.report).toEqual(original);
    expect(prisma.sharedReport.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { accountId: "acct-1", name: "Client report", createdBy: { isActive: true, isDeleted: false } },
      })
    );
  });
});

describe("Listing shared reports", () => {
  const list = async () => ((await (await GET()).json()) as Array<{ id: string }>).map((r) => r.id);

  beforeEach(() => {
    const createdBy = { isActive: true, isDeleted: false };
    db.reports = [
      { ...original, id: "own", createdByUserId: "user-1", createdBy },
      { ...original, id: "other", createdByUserId: "user-2", createdBy },
      { ...original, id: "removed", createdByUserId: "user-3", createdBy: { isActive: true, isDeleted: true } },
      { ...original, id: "deactivated", createdByUserId: "user-4", createdBy: { isActive: false, isDeleted: false } },
      { ...original, id: "elsewhere", accountId: "acct-2", createdByUserId: "user-5", createdBy },
    ];
    db.projectAccess = [];
    db.taskAccess = [];
  });

  it.each(["Owner", "Admin", "Manager"])("shows every working link of the workspace to %s with full access", async (role) => {
    db.user = { id: "user-1", role };

    expect(await list()).toEqual(["own", "other"]);
  });

  it.each([
    ["project", { projectAccess: [{ projectId: "p1" }] }],
    ["task", { taskAccess: [{ taskId: "t1" }] }],
  ])("shows only their own links to a manager with limited %s access", async (_kind, access) => {
    db.user = { id: "user-1", role: "Manager" };
    Object.assign(db, access);

    expect(await list()).toEqual(["own"]);
  });

  it.each(["Member", "Viewer"])("shows only their own links to %s", async (role) => {
    db.user = { id: "user-1", role };

    expect(await list()).toEqual(["own"]);
  });
});

describe("Deleting a shared report", () => {
  const remove = () => DELETE({} as NextRequest, { params: Promise.resolve({ id: "share-1" }) });

  beforeEach(() => {
    db.user = { id: "manager-1", role: "Manager" };
    db.report = { ...original };
    db.projectAccess = [];
    db.taskAccess = [];
  });

  it.each([
    ["project", { projectAccess: [{ projectId: "p1" }] }],
    ["task", { taskAccess: [{ taskId: "t1" }] }],
  ])("keeps a report created by someone else for a manager with limited %s access", async (_kind, access) => {
    Object.assign(db, access);

    expect((await remove()).status).toBe(404);
    expect(db.report).toEqual(original);
  });

  it("lets a manager with limited access delete their own report", async () => {
    db.user = { id: "owner-1", role: "Manager" };
    db.projectAccess = [{ projectId: "p1" }];

    expect((await remove()).status).toBe(204);
    expect(db.report).toEqual({});
  });

  it("lets a manager with full access delete a report created by someone else", async () => {
    expect((await remove()).status).toBe(204);
    expect(db.report).toEqual({});
  });
});
