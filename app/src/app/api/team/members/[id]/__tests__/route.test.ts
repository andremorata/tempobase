import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => ({
  requireOwnerOrAdmin: vi.fn(),
  getCurrentTenantId: vi.fn(),
  getCurrentUserId: vi.fn(),
  authErrorResponse: vi.fn(() => null),
}));

const prismaMock = vi.hoisted(() => ({
  prisma: {
    user: { findFirst: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/auth/helpers", () => authMock);
vi.mock("@/lib/db/prisma", () => prismaMock);
vi.mock("@/lib/audit/logger", () => ({ createAuditLog }));

const createAuditLog = vi.hoisted(() => vi.fn());

import { DELETE, PUT } from "../route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const put = (id: string, body: unknown) =>
  PUT({ json: async () => body } as NextRequest, params(id));

function actAs(role: string, id = "actor") {
  authMock.requireOwnerOrAdmin.mockResolvedValue({ user: { id, role } });
  authMock.getCurrentUserId.mockResolvedValue(id);
}

function target(role: string) {
  prismaMock.prisma.user.findFirst.mockResolvedValue({ id: "target", role });
}

describe("team member role rules", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.getCurrentTenantId.mockResolvedValue("acct");
    prismaMock.prisma.user.update.mockResolvedValue({ id: "target" });
  });

  it("stops an Admin from granting Owner or Admin", async () => {
    actAs("Admin");
    target("Member");

    expect((await put("target", { role: "Owner" })).status).toBe(403);
    expect((await put("target", { role: "Admin" })).status).toBe(403);
    expect(prismaMock.prisma.user.update).not.toHaveBeenCalled();
  });

  it("stops an Admin from changing or removing an Owner", async () => {
    actAs("Admin");
    target("Owner");

    expect((await put("target", { role: "Viewer" })).status).toBe(403);
    expect((await DELETE({} as NextRequest, params("target"))).status).toBe(403);
    expect(prismaMock.prisma.user.update).not.toHaveBeenCalled();
  });

  it("stops anyone from changing their own role", async () => {
    actAs("Admin", "target");
    target("Admin");

    expect((await put("target", { role: "Owner" })).status).toBe(403);
  });

  it("lets an Admin manage regular roles and an Owner manage anyone", async () => {
    actAs("Admin");
    target("Member");
    expect((await put("target", { role: "Manager" })).status).toBe(200);

    actAs("Owner");
    target("Admin");
    expect((await put("target", { role: "Owner" })).status).toBe(200);
  });

  it("records a role change in the audit log, and nothing when nothing changes", async () => {
    actAs("Owner");
    prismaMock.prisma.user.findFirst.mockResolvedValue({ id: "target", email: "ana@example.com", role: "Member" });

    prismaMock.prisma.user.update.mockResolvedValue({ id: "target", role: "Member" });
    await put("target", { role: "Member" });
    expect(createAuditLog).not.toHaveBeenCalled();

    prismaMock.prisma.user.update.mockResolvedValue({ id: "target", role: "Manager" });
    await put("target", { role: "Manager" });
    expect(createAuditLog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        accountId: "acct",
        actorUserId: "actor",
        action: "update",
        entityType: "User",
        entityId: "target",
        summary: "Changed the role of ana@example.com from Member to Manager",
        changesJson: { before: { role: "Member" }, after: { role: "Manager" } },
      }),
    );
  });

  it.each([
    [false, "Stopped ana@example.com from viewing amounts"],
    [true, "Allowed ana@example.com to view amounts"],
  ])("records a change of canViewAmounts to %s", async (canViewAmounts, summary) => {
    actAs("Owner");
    const member = { id: "target", email: "ana@example.com", role: "Member" };
    prismaMock.prisma.user.findFirst.mockResolvedValue({ ...member, canViewAmounts: !canViewAmounts });
    prismaMock.prisma.user.update.mockResolvedValue({ ...member, canViewAmounts });

    await put("target", { canViewAmounts });
    expect(createAuditLog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: "update",
        entityType: "User",
        entityId: "target",
        summary,
        changesJson: { before: { canViewAmounts: !canViewAmounts }, after: { canViewAmounts } },
      }),
    );
  });

  it("records the removal of a member", async () => {
    actAs("Owner");
    prismaMock.prisma.user.findFirst.mockResolvedValue({ id: "target", email: "ana@example.com", role: "Member" });

    expect((await DELETE({} as NextRequest, params("target"))).status).toBe(200);
    expect(createAuditLog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        accountId: "acct",
        actorUserId: "actor",
        action: "delete",
        entityType: "User",
        entityId: "target",
        summary: "Removed ana@example.com from the workspace",
      }),
    );
  });
});
