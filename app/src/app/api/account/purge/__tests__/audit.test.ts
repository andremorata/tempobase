import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createAuditLog = vi.hoisted(() => vi.fn());
const compare = vi.hoisted(() => vi.fn());
const owners = vi.hoisted(() => ({ current: [{ id: "owner" }, { id: "owner-2" }] }));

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
    user: {
      findUnique: vi.fn(async () => ({ id: "owner", passwordHash: "hash" })),
      findMany: vi.fn(async () => owners.current),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    ...Object.fromEntries(
      ["timeEntry", "projectTask", "project", "client", "tag", "accountInvite"].map((m) => [m, { updateMany: vi.fn() }]),
    ),
    timeEntryTag: { deleteMany: vi.fn() },
    account: { update: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(prisma)),
  },
}));

import { prisma } from "@/lib/db/prisma";
import { POST as deleteMe } from "../me/route";
import { POST as deleteWorkspace } from "../workspace/route";

describe.each([
  ["their own user", deleteMe, "DELETE MY ACCOUNT", { entityType: "User", entityId: "owner" }],
  ["the workspace", deleteWorkspace, "DELETE WORKSPACE", { entityType: "Account", entityId: "acct" }],
])("Deleting %s", (_name, handler, confirmationText, entity) => {
  const call = () => handler({ json: async () => ({ confirmationText, currentPassword: "secret" }) } as NextRequest);

  beforeEach(() => {
    vi.clearAllMocks();
    owners.current = [{ id: "owner" }, { id: "owner-2" }];
  });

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

describe("The last active Owner", () => {
  const send = (handler: typeof deleteMe, confirmationText: string) =>
    handler({ json: async () => ({ confirmationText, currentPassword: "secret" }) } as NextRequest);

  beforeEach(() => {
    vi.clearAllMocks();
    compare.mockResolvedValue(true);
    owners.current = [{ id: "owner" }];
  });

  it("cannot delete their own user", async () => {
    const response = await send(deleteMe, "DELETE MY ACCOUNT");

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("LAST_OWNER");
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("can still delete the whole workspace", async () => {
    expect((await send(deleteWorkspace, "DELETE WORKSPACE")).status).toBe(200);
    expect(prisma.account.update).toHaveBeenCalledOnce();
  });
});
