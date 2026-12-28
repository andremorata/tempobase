import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createAuditLog = vi.hoisted(() => vi.fn());
const compare = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/helpers", () => {
  const user = { id: "owner", accountId: "acct", email: "owner@example.com", name: "Owner Example", role: "Owner" };
  return {
    requireAuth: vi.fn(async () => ({ user })),
    requireOwner: vi.fn(async () => ({ user })),
    getCurrentTenantId: vi.fn(async () => "acct"),
    getCurrentUserId: vi.fn(async () => "owner"),
    authErrorResponse: vi.fn(() => null),
  };
});
vi.mock("bcryptjs", () => ({ default: { compare } }));
vi.mock("@/lib/audit/logger", () => ({ createAuditLog }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => ({ id: "owner", passwordHash: "hash" })), update: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { POST as deleteMe } from "../me/route";
import { POST as deleteWorkspace } from "../workspace/route";

describe.each([
  ["their own user", deleteMe, "DELETE MY ACCOUNT", { entityType: "User", entityId: "owner" }],
  ["the workspace", deleteWorkspace, "DELETE WORKSPACE", { entityType: "Account", entityId: "acct" }],
])("Deleting %s", (_name, handler, confirmationText, entity) => {
  const call = () => handler({ json: async () => ({ confirmationText, currentPassword: "secret" }) } as NextRequest);

  beforeEach(() => vi.clearAllMocks());

  it("writes one audit record", async () => {
    compare.mockResolvedValue(true);

    expect((await call()).status).toBe(200);
    expect(createAuditLog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        accountId: "acct",
        actorUserId: "owner",
        actorEmail: "owner@example.com",
        actorRole: "Owner",
        action: "delete",
        ...entity,
      }),
    );
  });

  it("writes nothing when the password does not match", async () => {
    compare.mockResolvedValue(false);

    expect((await call()).status).toBe(400);
    expect(createAuditLog).not.toHaveBeenCalled();
  });
});
