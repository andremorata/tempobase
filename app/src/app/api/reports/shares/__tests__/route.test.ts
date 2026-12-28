import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { id: "member-1", role: "Member" },
  report: {} as Record<string, unknown>,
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
        Promise.resolve(where.name === db.report.name ? { ...db.report } : null)
      ),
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

import { POST } from "../route";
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
